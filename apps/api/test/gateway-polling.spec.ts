import { Logger, type INestApplication } from '@nestjs/common';
import request from 'supertest';
import { ExpiryService } from '../src/orders/expiry.service';
import { LATE_PAYMENT_WINDOW_MS, PaymentEvidenceService } from '../src/providers/payment-evidence.service';
import { ProviderRegistry, type ProviderEvidence } from '../src/providers/payment-provider';
import {
  EXPIRED_OLD_POLL_INTERVAL_MS,
  EXPIRED_POLL_INTERVAL_MS,
  PENDING_POLL_INTERVAL_MS,
  StatusPollerService,
} from '../src/providers/status-poller.service';
import type { PrismaService } from '../src/prisma/prisma.service';
import { FakeProvider } from './fake-provider';
import {
  approve,
  asKey,
  createAccount,
  createApp,
  createGatewayAccount,
  createKey,
  resetDatabase,
  signup,
} from './helpers';

describe('Gateway status polling, expiry and late payments', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let poller: StatusPollerService;
  let expiry: ExpiryService;
  let evidence: PaymentEvidenceService;
  const fake = new FakeProvider('RAZORPAY');

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    app.get(ProviderRegistry).register(fake);
    poller = app.get(StatusPollerService);
    expiry = app.get(ExpiryService);
    evidence = app.get(PaymentEvidenceService);
  });
  afterAll(async () => app.close());
  beforeEach(async () => {
    await resetDatabase(prisma);
    fake.reset();
  });

  const server = () => app.getHttpServer();
  const orderOf = (orderNo: string) => prisma.order.findUniqueOrThrow({ where: { orderNo } });
  const checked = (orderNo: string, msAgo: number) =>
    prisma.order.update({ where: { orderNo }, data: { lastCheckedAt: new Date(Date.now() - msAgo) } });
  const setStatus = (orderNo: string, status: 'EXPIRED' | 'CANCELLED', expiresMsAgo = 60_000) =>
    prisma.order.update({
      where: { orderNo },
      data: { status, expiresAt: new Date(Date.now() - expiresMsAgo) },
    });
  const paid = () => {
    fake.statusFor = () => ({ status: 'paid' });
  };

  async function merchant(environment: 'live' | 'sandbox' = 'live') {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, environment);
    return { owner, key };
  }

  async function createOrder(m: Awaited<ReturnType<typeof merchant>>) {
    const res = await asKey(request(server()).post('/v1/orders'), m.key)
      .send({ amount: '499', client_order_id: `c-${Math.random().toString(36).slice(2)}` })
      .expect(201);
    return res.body.order_no as string;
  }

  /** A live gateway order whose hosted checkout was started (so the customer could have paid). */
  async function startedOrder() {
    const m = await merchant();
    await createGatewayAccount(app, m.owner.token, 'razorpay');
    const orderNo = await createOrder(m);
    await request(server()).post(`/v1/checkout/${orderNo}/start`).expect(200);
    return { ...m, orderNo };
  }

  describe('polling job', () => {
    it('asks the provider about a started pending order and marks it paid', async () => {
      const a = await startedOrder();
      paid();
      expect(await poller.pollOnce()).toBe(1);
      expect(fake.calls.status).toBe(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('leaves the order pending while the provider says pending', async () => {
      const a = await startedOrder();
      await poller.pollOnce();
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('skips orders that need no check: never started, manual UPI, sandbox, paid, and cancelled long ago', async () => {
      // Gateway order that was never started.
      const unstarted = await merchant();
      await createGatewayAccount(app, unstarted.owner.token, 'razorpay');
      await createOrder(unstarted);
      // Manual UPI order.
      const manual = await merchant();
      await createAccount(app, manual.owner.token);
      await createOrder(manual);
      // Sandbox order.
      const sandbox = await merchant('sandbox');
      await createAccount(app, sandbox.owner.token);
      await createOrder(sandbox);
      // An already paid gateway order, and one cancelled past the 24-hour window.
      const done = await startedOrder();
      await prisma.order.update({ where: { orderNo: done.orderNo }, data: { status: 'PAID', paidAt: new Date() } });
      const cancelled = await startedOrder();
      await setStatus(cancelled.orderNo, 'CANCELLED', LATE_PAYMENT_WINDOW_MS + 60_000);

      expect(await poller.pollOnce()).toBe(0);
      expect(fake.calls.status).toBe(0);
    });

    it('checks a pending order at most every 30 seconds and an expired one every 5 minutes', async () => {
      const pending = await startedOrder();
      const expired = await startedOrder();
      await setStatus(expired.orderNo, 'EXPIRED');

      expect(await poller.pollOnce()).toBe(2); // never checked yet
      expect(await poller.pollOnce()).toBe(0); // just checked

      await checked(pending.orderNo, PENDING_POLL_INTERVAL_MS + 1_000);
      await checked(expired.orderNo, PENDING_POLL_INTERVAL_MS + 1_000);
      expect(await poller.pollOnce()).toBe(1); // only the pending one is due again

      await checked(expired.orderNo, EXPIRED_POLL_INTERVAL_MS + 1_000);
      expect(await poller.pollOnce()).toBe(1); // now the expired one
    });

    it('checks an order that expired over an hour ago only every 30 minutes', async () => {
      const a = await startedOrder();
      await setStatus(a.orderNo, 'EXPIRED', 2 * 3_600_000);
      expect(await poller.pollOnce()).toBe(1); // never checked yet
      await checked(a.orderNo, EXPIRED_POLL_INTERVAL_MS + 1_000);
      expect(await poller.pollOnce()).toBe(0); // the 5-minute rhythm only applies in the first hour
      await checked(a.orderNo, EXPIRED_OLD_POLL_INTERVAL_MS + 1_000);
      expect(await poller.pollOnce()).toBe(1);
    });

    it('also checks cancelled orders: cancelling does not close the hosted session, so the customer can still pay', async () => {
      const a = await startedOrder();
      await setStatus(a.orderNo, 'CANCELLED', -600_000); // cancelled before its expiry time
      paid();
      const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        expect(await poller.pollOnce()).toBe(1);
        expect(spy.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('cancelled order'))).toHaveLength(1);
      } finally {
        spy.mockRestore();
      }
      expect((await orderOf(a.orderNo)).status).toBe('CANCELLED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_cancel' } })).toBe(1);
    });

    it('turns an expired order paid when the payment shows up inside the 24-hour window', async () => {
      const a = await startedOrder();
      await setStatus(a.orderNo, 'EXPIRED', 2 * 3_600_000);
      paid();
      await poller.pollOnce();
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
      expect(await prisma.auditLog.count({ where: { action: 'order.late_payment' } })).toBe(1);
    });

    it('stops asking about an order once its late-payment window is over', async () => {
      const a = await startedOrder();
      await setStatus(a.orderNo, 'EXPIRED', LATE_PAYMENT_WINDOW_MS + 60_000);
      paid();
      expect(await poller.pollOnce()).toBe(0);
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');
    });

    it('survives provider errors and keeps checking the other orders', async () => {
      const a = await startedOrder();
      const b = await startedOrder();
      fake.statusFor = (order) => {
        if (order.orderNo === a.orderNo) throw new Error('provider exploded');
        return { status: 'paid' };
      };
      expect(await poller.pollOnce()).toBe(2);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
      expect((await orderOf(b.orderNo)).status).toBe('PAID');
    });

    it('handles at most the batch limit per run, least recently checked first', async () => {
      const orders = [await startedOrder(), await startedOrder(), await startedOrder()];
      await checked(orders[0].orderNo, PENDING_POLL_INTERVAL_MS + 5_000);
      expect(await poller.pollOnce(new Date(), 2)).toBe(2);
      // The never-checked orders went first; the one checked a while ago waits for the next run.
      expect(fake.calls.status).toBe(2);
      expect((await orderOf(orders[0].orderNo)).lastCheckedAt!.getTime()).toBeLessThan(
        Date.now() - PENDING_POLL_INTERVAL_MS,
      );
      expect(await poller.pollOnce()).toBe(1);
      expect(fake.calls.status).toBe(3);
    });

    it('asks the provider once per order when several runs overlap (other API instances)', async () => {
      await startedOrder();
      await startedOrder();
      await Promise.all([poller.pollOnce(), poller.pollOnce(), poller.pollOnce()]);
      expect(fake.calls.status).toBe(2);
    });

    it('does nothing from its own timer while tests run', async () => {
      const a = await startedOrder();
      paid();
      await poller.run();
      expect(fake.calls.status).toBe(0);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });
  });

  describe('expiry job', () => {
    it('asks the provider before expiring a gateway order, so a payment made just now is not lost', async () => {
      const a = await startedOrder();
      await prisma.order.update({ where: { orderNo: a.orderNo }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      paid();
      await expiry.run();
      expect(fake.calls.status).toBe(1);
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('still expires the order when the provider cannot be reached (the late-payment window covers it)', async () => {
      const a = await startedOrder();
      await prisma.order.update({ where: { orderNo: a.orderNo }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      fake.statusError = new Error('provider down');
      await expiry.run();
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');

      // ...and once the provider is back, the poller finds the payment.
      fake.statusError = null;
      paid();
      await poller.pollOnce();
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('still expires everything when the pre-expiry look runs out of time, and never overlaps itself', async () => {
      const a = await startedOrder();
      const manual = await merchant();
      await createAccount(app, manual.owner.token);
      const manualNo = await createOrder(manual);
      for (const orderNo of [a.orderNo, manualNo]) {
        await prisma.order.update({ where: { orderNo }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      }
      // A zero time budget: no provider call is started at all.
      expect(await poller.confirmBeforeExpiry(new Date(), 200, 0)).toBe(0);
      expect(fake.calls.status).toBe(0);

      // Two overlapping runs: the second returns at once, the provider is asked once.
      await Promise.all([expiry.run(), expiry.run()]);
      expect(fake.calls.status).toBe(1);
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');
      expect((await orderOf(manualNo)).status).toBe('EXPIRED');
    });

    it('still expires orders when looking up the due gateway orders fails', async () => {
      const a = await startedOrder();
      await prisma.order.update({ where: { orderNo: a.orderNo }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      const spy = jest.spyOn(prisma.order, 'findMany').mockRejectedValueOnce(new Error('db hiccup'));
      try {
        await expiry.run();
      } finally {
        spy.mockRestore();
      }
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');
      // The run flag was released: the next run works.
      paid();
      await poller.pollOnce();
      expect((await orderOf(a.orderNo)).status).toBe('PAID');
    });

    it('does nothing from its own timer while tests run', async () => {
      const a = await startedOrder();
      await prisma.order.update({ where: { orderNo: a.orderNo }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      await expiry.tick();
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
      expect(fake.calls.status).toBe(0);
    });

    it('expires manual UPI orders without asking any provider', async () => {
      const m = await merchant();
      await createAccount(app, m.owner.token);
      const orderNo = await createOrder(m);
      await prisma.order.update({ where: { orderNo }, data: { expiresAt: new Date(Date.now() - 1_000) } });
      await expiry.run();
      expect((await orderOf(orderNo)).status).toBe('EXPIRED');
      expect(fake.calls.status).toBe(0);
    });
  });

  describe('alerts for payments that cannot simply be accepted', () => {
    const paidEvidence = (orderNo: string, providerTxnId: string): ProviderEvidence => ({
      status: 'paid',
      orderNo,
      amountPaise: 49_900n,
      currency: 'INR',
      providerTxnId,
      occurredAt: new Date(),
      raw: {},
    });
    const accountOf = async (orderNo: string) =>
      (await prisma.order.findUniqueOrThrow({ where: { orderNo } })).paymentAccountId!;

    async function alerts(run: () => Promise<unknown>) {
      const spy = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      try {
        await run();
        return spy.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('ACTION NEEDED'));
      } finally {
        spy.mockRestore();
      }
    }

    it('logs one error when a payment arrives for a cancelled order, however often it is reported', async () => {
      const a = await startedOrder();
      await setStatus(a.orderNo, 'CANCELLED');
      const accountId = await accountOf(a.orderNo);
      const lines = await alerts(async () => {
        await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_1'));
        await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_1'));
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(a.orderNo);
      expect(lines[0]).toContain('txn_1');
      expect(lines[0]).toContain('cancelled order');
      expect((await orderOf(a.orderNo)).status).toBe('CANCELLED');
    });

    it('logs one error when a payment arrives after the 24-hour window', async () => {
      const a = await startedOrder();
      await setStatus(a.orderNo, 'EXPIRED', LATE_PAYMENT_WINDOW_MS + 60_000);
      const accountId = await accountOf(a.orderNo);
      const lines = await alerts(async () => {
        await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_2'));
        await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_2'));
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('late-payment window');
      expect((await orderOf(a.orderNo)).status).toBe('EXPIRED');
      expect(await prisma.auditLog.count({ where: { action: 'order.paid_after_expiry_window' } })).toBe(1);
    });

    it('logs one error when the customer paid twice', async () => {
      const a = await startedOrder();
      const accountId = await accountOf(a.orderNo);
      await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_first'));
      const lines = await alerts(async () => {
        await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_second'));
        await evidence.apply(accountId, paidEvidence(a.orderNo, 'txn_second'));
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('paid twice');
    });

    it('records and alerts once when the provider says paid but the evidence does not match the order', async () => {
      const a = await startedOrder();
      const accountId = await accountOf(a.orderNo);
      const wrongAmount = { ...paidEvidence(a.orderNo, 'txn_off'), amountPaise: 49_901n };
      const lines = await alerts(async () => {
        await evidence.apply(accountId, wrongAmount);
        await evidence.apply(accountId, wrongAmount); // the poller sees the same thing again
        await evidence.apply(accountId, { ...wrongAmount, currency: 'USD' }); // same transaction, another problem
      });
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('amount_mismatch');
      expect(lines[0]).toContain('txn_off');
      expect(lines[0]).not.toContain('49901'); // no amounts or payloads in the log line
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
      const rows = await prisma.auditLog.findMany({ where: { action: 'order.payment_rejected' } });
      expect(rows).toHaveLength(1);
      expect(rows[0].metadata).toMatchObject({
        providerTxnId: 'txn_off',
        reason: 'amount_mismatch',
        providerAmountPaise: '49901',
        orderAmountPaise: '49900',
      });
    });

    it('raises the mismatch alert from the polling job too, and does not repeat it every poll', async () => {
      const a = await startedOrder();
      fake.statusFor = () => ({ status: 'paid', amountPaise: 100n });
      const lines = await alerts(async () => {
        await poller.pollOnce();
        await checked(a.orderNo, PENDING_POLL_INTERVAL_MS + 1_000);
        await poller.pollOnce();
      });
      expect(lines).toHaveLength(1);
      expect(fake.calls.status).toBe(2);
      expect((await orderOf(a.orderNo)).status).toBe('PENDING');
    });

    it('keeps a transaction id with control characters out of the log line', async () => {
      const a = await startedOrder();
      const accountId = await accountOf(a.orderNo);
      const lines = await alerts(() =>
        evidence.apply(accountId, {
          ...paidEvidence(a.orderNo, 'txn\nFAKE LOG LINE\u0007'),
          amountPaise: 1n,
        }),
      );
      expect(lines).toHaveLength(1);
      expect(lines[0].includes('\n')).toBe(false);
      expect(lines[0].includes('\u0007')).toBe(false);
    });

    it('does not raise an alert for an ordinary or a late-but-in-window payment', async () => {
      const a = await startedOrder();
      const b = await startedOrder();
      await setStatus(b.orderNo, 'EXPIRED', 2 * 3_600_000);
      const lines = await alerts(async () => {
        await evidence.apply(await accountOf(a.orderNo), paidEvidence(a.orderNo, 'txn_a'));
        await evidence.apply(await accountOf(b.orderNo), paidEvidence(b.orderNo, 'txn_b'));
      });
      expect(lines).toHaveLength(0);
    });
  });
});
