import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  CLOCK_SKEW_MS,
  LATE_PAYMENT_WINDOW_MS,
  PaymentEvidenceService,
} from '../src/providers/payment-evidence.service';
import type { ProviderEvidence } from '../src/providers/payment-provider';
import type { PrismaService } from '../src/prisma/prisma.service';
import { approve, asKey, createApp, createGatewayAccount, createKey, resetDatabase, signup } from './helpers';

describe('PaymentEvidenceService', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let evidenceService: PaymentEvidenceService;
  let orderCounter = 0;

  beforeAll(async () => {
    ({ app, prisma } = await createApp());
    evidenceService = app.get(PaymentEvidenceService);
  });
  afterAll(async () => app.close());
  beforeEach(async () => resetDatabase(prisma));

  /** A live merchant with one gateway account and one pending order of ₹499.00. */
  async function setup() {
    const owner = await signup(app);
    await approve(prisma, owner.merchantId);
    const key = await createKey(app, owner.token, 'live');
    const account = await createGatewayAccount(app, owner.token, 'razorpay');
    const res = await asKey(request(app.getHttpServer()).post('/v1/orders'), key)
      .send({ amount: '499', client_order_id: `inv-${(orderCounter += 1)}` })
      .expect(201);
    return { owner, key, account, orderNo: res.body.order_no as string };
  }

  const evidenceFor = (orderNo: string, overrides: Partial<ProviderEvidence> = {}): ProviderEvidence => ({
    status: 'paid',
    orderNo,
    amountPaise: 49900n,
    currency: 'INR',
    providerTxnId: 'txn_1',
    utr: '412345678901',
    occurredAt: new Date(),
    raw: { id: 'txn_1', status: 'captured', signature: 'abc', client_secret: 'shh', nested: { token: 't', ok: 1 } },
    ...overrides,
  });

  const orderOf = (orderNo: string) => prisma.order.findUniqueOrThrow({ where: { orderNo } });
  const audits = (action: string) => prisma.auditLog.findMany({ where: { action } });

  it('marks a pending order paid from valid evidence', async () => {
    const { account, orderNo } = await setup();
    const result = await evidenceService.apply(account.id, evidenceFor(orderNo));
    expect(result).toEqual({ outcome: 'paid' });

    const order = await orderOf(orderNo);
    expect(order).toMatchObject({
      status: 'PAID',
      verifiedBy: 'PROVIDER',
      providerTxnId: 'txn_1',
      utr: '412345678901',
    });
    expect(order.paidAt).not.toBeNull();
  });

  it('stores a sanitized provider response without secrets or signatures', async () => {
    const { account, orderNo } = await setup();
    await evidenceService.apply(account.id, evidenceFor(orderNo));
    const stored = JSON.stringify((await orderOf(orderNo)).providerResponse);
    expect(stored).toContain('captured');
    expect(stored).not.toContain('abc');
    expect(stored).not.toContain('shh');
    expect(stored).not.toContain('"token"');
  });

  it('is idempotent: the same evidence twice changes nothing the second time', async () => {
    const { account, orderNo } = await setup();
    await evidenceService.apply(account.id, evidenceFor(orderNo));
    const first = await orderOf(orderNo);
    const second = await evidenceService.apply(account.id, evidenceFor(orderNo, { occurredAt: new Date() }));
    expect(second).toEqual({ outcome: 'already_paid' });
    const after = await orderOf(orderNo);
    expect(after.paidAt).toEqual(first.paidAt);
    expect(await audits('order.duplicate_payment')).toHaveLength(0);
  });

  it('audits a second, different transaction on a paid order', async () => {
    const { account, orderNo } = await setup();
    await evidenceService.apply(account.id, evidenceFor(orderNo));
    await evidenceService.apply(account.id, evidenceFor(orderNo, { providerTxnId: 'txn_2' }));
    await evidenceService.apply(account.id, evidenceFor(orderNo, { providerTxnId: 'txn_2' }));
    expect((await orderOf(orderNo)).providerTxnId).toBe('txn_1');
    expect(await audits('order.duplicate_payment')).toHaveLength(1);
  });

  describe('rejects evidence that does not match', () => {
    const cases: [string, (orderNo: string) => Partial<ProviderEvidence>, string][] = [
      ['amount one paisa too high', () => ({ amountPaise: 49901n }), 'amount_mismatch'],
      ['amount one paisa too low', () => ({ amountPaise: 49899n }), 'amount_mismatch'],
      ['a different order number', () => ({ orderNo: 'ORDAAAAAAAAAAAAAAAA' }), 'order_not_found'],
      ['non-INR currency', () => ({ currency: 'USD' }), 'currency_mismatch'],
      ['a missing timestamp', () => ({ occurredAt: null }), 'missing_timestamp'],
      ['an invalid timestamp', () => ({ occurredAt: new Date('nope') }), 'missing_timestamp'],
      [
        'a timestamp in the future',
        () => ({ occurredAt: new Date(Date.now() + CLOCK_SKEW_MS + 60_000) }),
        'timestamp_in_future',
      ],
      [
        'a timestamp before the order existed',
        () => ({ occurredAt: new Date(Date.now() - CLOCK_SKEW_MS - 60 * 60_000) }),
        'timestamp_before_order',
      ],
      ['a missing transaction id', () => ({ providerTxnId: '' }), 'missing_transaction_id'],
    ];

    it.each(cases)('%s', async (_name, override, reason) => {
      const { account, orderNo } = await setup();
      const result = await evidenceService.apply(account.id, evidenceFor(orderNo, override(orderNo)));
      expect(result).toEqual({ outcome: 'rejected', reason });
      expect((await orderOf(orderNo)).status).toBe('PENDING');
    });
  });

  it('accepts a timestamp slightly in the future (clock skew)', async () => {
    const { account, orderNo } = await setup();
    const result = await evidenceService.apply(
      account.id,
      evidenceFor(orderNo, { occurredAt: new Date(Date.now() + CLOCK_SKEW_MS - 30_000) }),
    );
    expect(result).toEqual({ outcome: 'paid' });
    expect((await orderOf(orderNo)).paidAt!.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it.each(['pending', 'failed'] as const)('ignores %s evidence', async (status) => {
    const { account, orderNo } = await setup();
    expect(await evidenceService.apply(account.id, evidenceFor(orderNo, { status }))).toEqual({ outcome: 'not_paid' });
    expect((await orderOf(orderNo)).status).toBe('PENDING');
  });

  it("never pays another merchant's order, even with matching details", async () => {
    const mine = await setup();
    const theirs = await setup();
    const result = await evidenceService.apply(theirs.account.id, evidenceFor(mine.orderNo));
    expect(result).toEqual({ outcome: 'rejected', reason: 'order_not_found' });
    expect((await orderOf(mine.orderNo)).status).toBe('PENDING');
  });

  it('does not pay sandbox orders', async () => {
    const { account, owner } = await setup();
    const sandboxKey = await createKey(app, owner.token, 'sandbox');
    const res = await asKey(request(app.getHttpServer()).post('/v1/orders'), sandboxKey)
      .send({ amount: '499', client_order_id: 'sbx-1' })
      .expect(201);
    const result = await evidenceService.apply(account.id, evidenceFor(res.body.order_no));
    expect(result).toMatchObject({ outcome: 'rejected' });
  });

  it('does not mark a cancelled order paid and writes an audit row (once per transaction)', async () => {
    const { key, account, orderNo } = await setup();
    await asKey(request(app.getHttpServer()).post(`/v1/orders/${orderNo}/cancel`), key).expect(200);

    expect(await evidenceService.apply(account.id, evidenceFor(orderNo))).toEqual({ outcome: 'paid_after_cancel' });
    await evidenceService.apply(account.id, evidenceFor(orderNo));
    expect((await orderOf(orderNo)).status).toBe('CANCELLED');
    expect(await audits('order.paid_after_cancel')).toHaveLength(1);
  });

  describe('late payments', () => {
    const expireNow = (orderNo: string, ago: number) =>
      prisma.order.update({
        where: { orderNo },
        data: { status: 'EXPIRED', expiresAt: new Date(Date.now() - ago) },
      });

    it('moves EXPIRED to PAID inside the late window and audits it', async () => {
      const { account, orderNo } = await setup();
      await expireNow(orderNo, 60 * 60_000);
      expect(await evidenceService.apply(account.id, evidenceFor(orderNo))).toEqual({ outcome: 'late_paid' });
      expect((await orderOf(orderNo)).status).toBe('PAID');
      expect(await audits('order.late_payment')).toHaveLength(1);
    });

    it('leaves the order EXPIRED once the late window has closed, with an audit row', async () => {
      const { account, orderNo } = await setup();
      await expireNow(orderNo, LATE_PAYMENT_WINDOW_MS + 60_000);
      expect(await evidenceService.apply(account.id, evidenceFor(orderNo))).toEqual({
        outcome: 'rejected',
        reason: 'late_window_closed',
      });
      expect((await orderOf(orderNo)).status).toBe('EXPIRED');
      expect(await audits('order.paid_after_expiry_window')).toHaveLength(1);
    });
  });

  it('pays exactly once when identical evidence arrives in parallel', async () => {
    const { account, orderNo } = await setup();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => evidenceService.apply(account.id, evidenceFor(orderNo))),
    );
    expect(results.filter((r) => r.outcome === 'paid')).toHaveLength(1);
    expect(results.filter((r) => r.outcome === 'already_paid')).toHaveLength(7);
    expect((await orderOf(orderNo)).status).toBe('PAID');
  });

  it('pays once when different transactions race, and audits the loser', async () => {
    const { account, orderNo } = await setup();
    const results = await Promise.all(
      ['txn_a', 'txn_b', 'txn_c'].map((id) =>
        evidenceService.apply(account.id, evidenceFor(orderNo, { providerTxnId: id })),
      ),
    );
    expect(results.filter((r) => r.outcome === 'paid')).toHaveLength(1);
    expect(await audits('order.duplicate_payment')).toHaveLength(2);
  });

  it('pays both orders when two payments with the same UTR are applied at the same moment', async () => {
    const { key, account, orderNo } = await setup();
    const second = await asKey(request(app.getHttpServer()).post('/v1/orders'), key)
      .send({ amount: '499', client_order_id: 'inv-race' })
      .expect(201);
    const results = await Promise.all([
      evidenceService.apply(account.id, evidenceFor(orderNo, { providerTxnId: 'race_1' })),
      evidenceService.apply(account.id, evidenceFor(second.body.order_no, { providerTxnId: 'race_2' })),
    ]);
    expect(results.every((r) => r.outcome === 'paid')).toBe(true);
    const orders = await prisma.order.findMany({ where: { status: 'PAID' } });
    expect(orders).toHaveLength(2);
    expect(orders.filter((o) => o.utr === '412345678901').length).toBeLessThanOrEqual(1);
  });

  it('keeps the payment but drops a UTR already used by another order of the same merchant', async () => {
    const { key, account, orderNo } = await setup();
    const second = await asKey(request(app.getHttpServer()).post('/v1/orders'), key)
      .send({ amount: '499', client_order_id: 'inv-second' })
      .expect(201);

    await evidenceService.apply(account.id, evidenceFor(orderNo));
    const result = await evidenceService.apply(
      account.id,
      evidenceFor(second.body.order_no, { providerTxnId: 'txn_9', utr: '412345678901' }),
    );
    expect(result).toEqual({ outcome: 'paid' });
    expect(await orderOf(second.body.order_no)).toMatchObject({ status: 'PAID', utr: null, providerTxnId: 'txn_9' });
  });
});
