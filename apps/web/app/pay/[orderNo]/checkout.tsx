'use client';

import {
  normalizeUtr,
  UTR_RE,
  type CheckoutView,
  type GatewayCheckoutAction,
  type StartCheckoutResponse,
} from '@upi/shared';
import QRCode from 'qrcode';
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { Icon } from '../../../components/Icon';
import { apiFetch, ApiError } from '../../../lib/api';
import styles from './checkout.module.css';

const POLL_MS = 4000;
const REDIRECT_DELAY_MS = 3000;

/** Same UPI parameters, opened in a specific app. */
const APPS = [
  { name: 'Google Pay', scheme: 'tez://upi/pay' },
  { name: 'PhonePe', scheme: 'phonepe://pay' },
  { name: 'Paytm', scheme: 'paytmmp://pay' },
];

function withScheme(intent: string, scheme: string) {
  return scheme + intent.slice(intent.indexOf('?'));
}

function formatInr(amount: string) {
  return Number(amount).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
}

function formatCountdown(ms: number) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

const TOUCH_QUERY = '(pointer: coarse)';

function subscribeTouch(onChange: () => void) {
  const query = window.matchMedia(TOUCH_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/** True on phones/tablets. False during server render. */
function useIsTouch() {
  return useSyncExternalStore(
    subscribeTouch,
    () => window.matchMedia(TOUCH_QUERY).matches,
    () => false,
  );
}

function loadErrorMessage(error: unknown) {
  if (error instanceof ApiError && error.status === 404) return 'This payment link is not valid.';
  return error instanceof Error ? error.message : 'Could not load this payment.';
}

/** Gateway pages must be https. Plain http is only allowed for localhost (tests and local development). */
function isSafeGatewayUrl(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname));
  } catch {
    return false;
  }
}

const CASHFREE_SDK_URL = 'https://sdk.cashfree.com/js/v3/cashfree.js';

interface CashfreeSdk {
  /** Resolves with an object; `error` is set when the checkout could not be opened or the payment failed. */
  checkout: (options: { paymentSessionId: string; redirectTarget: '_self' }) => unknown;
}
const SDK_LOAD_TIMEOUT_MS = 15_000;
const SDK_LOAD_FAILED = 'Could not load the payment page. Check your connection and try again.';
declare global {
  interface Window {
    Cashfree?: (config: { mode: 'sandbox' | 'production' }) => CashfreeSdk;
  }
}

let sdkLoading: Promise<void> | null = null;

/**
 * Loads Cashfree's official script (from Cashfree's own origin, as its docs describe). One load at a time; a failed
 * or slow load removes its script tag so a retry starts clean.
 */
function loadCashfreeSdk(): Promise<void> {
  if (window.Cashfree) return Promise.resolve();
  if (sdkLoading) return sdkLoading;
  sdkLoading = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error(SDK_LOAD_FAILED));
    };
    const timer = setTimeout(fail, SDK_LOAD_TIMEOUT_MS);
    script.src = CASHFREE_SDK_URL;
    script.async = true;
    script.onload = () => {
      clearTimeout(timer);
      resolve();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  }).finally(() => {
    sdkLoading = null;
  });
  return sdkLoading;
}

/** Sends the browser to the gateway: a redirect, a form POST with the gateway's fields, or Cashfree's script. */
async function launchGateway(checkout: GatewayCheckoutAction) {
  if (checkout.type === 'cashfree_sdk') {
    await loadCashfreeSdk();
    if (!window.Cashfree) throw new Error('The payment page could not be opened.');
    // Cashfree sends the customer to the order's return URL (our pay page) when they finish. If the page is opened,
    // this promise may never settle because the browser has left; an `error` result means it could not be opened.
    const result: unknown = await window.Cashfree({ mode: checkout.mode }).checkout({
      paymentSessionId: checkout.payment_session_id,
      redirectTarget: '_self',
    });
    if (typeof result === 'object' && result !== null && 'error' in result && result.error) {
      throw new Error('The payment page could not be opened. Please try again.');
    }
    return;
  }
  if (checkout.type === 'redirect') {
    if (!isSafeGatewayUrl(checkout.url)) throw new Error('The payment page address is not valid.');
    window.location.assign(checkout.url);
    return;
  }
  if (!isSafeGatewayUrl(checkout.action)) throw new Error('The payment page address is not valid.');
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = checkout.action;
  for (const [name, value] of Object.entries(checkout.fields)) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

export function Checkout({ orderNo, returned = false }: { orderNo: string; returned?: boolean }) {
  const [view, setView] = useState<CheckoutView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [qr, setQr] = useState<{ intent: string; dataUrl: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [notFound, setNotFound] = useState(false);
  const isTouch = useIsTouch();

  // First load, then poll while the order can still change. Responses that
  // arrive after the effect is cleaned up are ignored.
  const pending = view === null || view.status === 'pending';
  useEffect(() => {
    if (!pending || notFound) return;
    let active = true;
    const fetchView = () =>
      apiFetch<CheckoutView>(`/checkout/${encodeURIComponent(orderNo)}`)
        .then((next) => {
          if (!active) return;
          setView(next);
          setLoadError(null);
        })
        .catch((error: unknown) => {
          if (!active) return;
          setLoadError(loadErrorMessage(error));
          if (error instanceof ApiError && error.status === 404) setNotFound(true); // stop polling
        });

    void fetchView();
    const timer = setInterval(() => void fetchView(), POLL_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [orderNo, pending, notFound]);

  // Countdown clock.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  // QR code for the UPI link. Kept with the link it was made for, so a stale
  // QR is never shown for a different link.
  const intent = view?.upi_intent ?? null;
  useEffect(() => {
    if (!intent) return;
    let active = true;
    QRCode.toDataURL(intent, { margin: 1, width: 240, errorCorrectionLevel: 'M' })
      .then((dataUrl) => {
        if (active) setQr({ intent, dataUrl });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [intent]);
  const qrDataUrl = qr && qr.intent === intent ? qr.dataUrl : null;

  // Send the customer back to the merchant after payment.
  const redirectUrl = view?.status === 'paid' ? view.redirect_url : null;
  useEffect(() => {
    if (!redirectUrl) return;
    const timer = setTimeout(() => window.location.assign(redirectUrl), REDIRECT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [redirectUrl]);

  if (loadError && !view) {
    return (
      <Shell>
        <p className={`${styles.error} ${styles.loadError}`} role="alert">
          {loadError}
        </p>
      </Shell>
    );
  }
  if (!view) {
    return (
      <Shell>
        <p className={`${styles.muted} ${styles.loading}`}>Loading payment…</p>
      </Shell>
    );
  }

  const remainingMs = new Date(view.expires_at).getTime() - now;
  const awaitingReview = view.utr.submitted;

  return (
    <Shell view={view}>
      <section className={`${styles.card} ${styles.amountCard}`} aria-label="Amount">
        <p className={styles.eyebrow}>{view.status === 'paid' ? 'Amount paid' : 'Amount to pay'}</p>
        <p className={styles.amount}>{formatInr(view.amount)}</p>
        {pending && !awaitingReview && (
          <p className={styles.timer}>
            <Icon name="clock" size={14} />
            <span>
              Link expires in <strong>{formatCountdown(remainingMs)}</strong>
            </span>
          </p>
        )}
      </section>

      {view.environment === 'sandbox' && (
        <p className={styles.sandbox}>
          <Icon name="flask" size={16} />
          Test mode: no real money moves.
        </p>
      )}

      <div aria-live="polite" className={styles.live}>
        {view.status === 'paid' && (
          <Status tone="success" title="Payment received">
            {redirectUrl ? 'Taking you back to the merchant…' : 'You can close this page.'}
          </Status>
        )}
        {view.status === 'expired' && (
          <Status tone="error" title="This payment link has expired">
            {view.payment_method === 'gateway'
              ? `If money was taken from your account, the payment is still confirmed automatically. Contact ${view.merchant_name} if you do not hear back.`
              : `If you already paid, contact ${view.merchant_name} with your UTR.`}
          </Status>
        )}
        {view.status === 'cancelled' && (
          <Status tone="error" title="This payment was cancelled">
            Contact {view.merchant_name} if you think this is a mistake.
          </Status>
        )}
        {pending && returned && view.payment_method === 'gateway' && (
          <Status tone="info" title="Confirming your payment…">
            Keep this page open. It updates by itself as soon as {view.provider_name} confirms.
          </Status>
        )}
        {pending && awaitingReview && (
          <Status tone="info" title="Checking your payment">
            We received your UTR. {view.merchant_name} is confirming it. Keep this page open, or come back to this link
            later.
          </Status>
        )}
      </div>

      {pending && !awaitingReview && (
        <>
          {view.payment_method === 'gateway' && <GatewayPay view={view} returned={returned} />}

          {intent && (
            <section className={styles.card}>
              {isTouch && (
                <>
                  <h2 className={styles.sectionTitle}>Pay using</h2>
                  <ul className={styles.apps}>
                    {APPS.map((app) => (
                      <li key={app.name}>
                        <a className={styles.appRow} href={withScheme(intent, app.scheme)}>
                          <span className={styles.appTile} aria-hidden="true">
                            {app.name.slice(0, 1)}
                          </span>
                          {app.name}
                          <Icon name="chevron" size={18} className={styles.chevron} />
                        </a>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <div className={styles.qrRow}>
                {qrDataUrl && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    className={styles.qr}
                    src={qrDataUrl}
                    alt={`UPI QR code to pay ${formatInr(view.amount)}`}
                    width={240}
                    height={240}
                  />
                )}
                <div className={styles.qrText}>
                  <h2 className={styles.sectionTitle}>{isTouch ? 'Or scan the QR' : 'Scan to pay'}</h2>
                  <p className={styles.muted}>
                    {isTouch ? 'Tap your UPI app, or scan the QR from another phone.' : 'Scan with any UPI app.'}
                  </p>
                  {view.payee_name && <p className={styles.payee}>Paying {view.payee_name}</p>}
                </div>
              </div>
              {isTouch && (
                <div className={styles.stickyPay}>
                  <a className={`${styles.primary} ${styles.big}`} href={intent}>
                    Open UPI app
                  </a>
                </div>
              )}
            </section>
          )}

          {view.utr.enabled && <UtrForm view={view} onSubmitted={setView} />}

          {view.environment === 'sandbox' && <SandboxControls orderNo={view.order_no} onDone={setView} />}
        </>
      )}

      {loadError && (
        <p className={styles.error} role="alert">
          {loadError}
        </p>
      )}
    </Shell>
  );
}

function GatewayPay({ view, returned }: { view: CheckoutView; returned: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const provider = view.provider_name ?? 'the payment gateway';

  // Coming back with the Back button can restore this page from the browser's cache with the button still disabled.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(false);
    };
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  async function start() {
    setBusy(true);
    setError(null);
    try {
      const { checkout } = await apiFetch<StartCheckoutResponse>(
        `/checkout/${encodeURIComponent(view.order_no)}/start`,
        {
          method: 'POST',
        },
      );
      await launchGateway(checkout);
      // The browser is leaving this page; keep the button disabled until it does.
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start the payment.');
      setBusy(false);
    }
  }

  return (
    <section className={`${styles.card} ${styles.center}`}>
      <button
        className={`${returned ? styles.secondary : styles.primary} ${styles.big}`}
        type="button"
        onClick={() => void start()}
        disabled={busy}
      >
        {busy
          ? 'Opening…'
          : returned
            ? 'Payment not completed? Try again'
            : `Pay ${formatInr(view.amount)} with ${provider}`}
      </button>
      <p className={styles.muted}>You will be taken to {provider} to pay securely, then brought back here.</p>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function UtrForm({ view, onSubmitted }: { view: CheckoutView; onSubmitted: (view: CheckoutView) => void }) {
  const [utr, setUtr] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (view.utr.attempts_left === 0) {
    return <p className={styles.error}>No UTR attempts left. Contact {view.merchant_name}.</p>;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = normalizeUtr(utr);
    if (!UTR_RE.test(value)) {
      setError('Enter the 12-digit UTR / UPI reference number from your UPI app.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSubmitted(
        await apiFetch<CheckoutView>(`/checkout/${encodeURIComponent(view.order_no)}/utr`, {
          method: 'POST',
          body: JSON.stringify({ utr: value }),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit the UTR.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={`${styles.card} ${styles.utr}`} onSubmit={submit} noValidate>
      <h2 className={styles.sectionTitle}>Already paid?</h2>
      {view.utr.review_note && <p className={styles.error}>Your last UTR was not accepted: {view.utr.review_note}</p>}
      <label htmlFor="utr">Enter the 12-digit UTR (UPI reference) from your UPI app</label>
      <input
        id="utr"
        inputMode="numeric"
        autoComplete="off"
        maxLength={20}
        placeholder="e.g. 412345678901"
        value={utr}
        onChange={(e) => setUtr(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? 'utr-error' : undefined}
      />
      {error && (
        <p id="utr-error" className={styles.error} role="alert">
          {error}
        </p>
      )}
      <button className={styles.secondary} type="submit" disabled={busy}>
        {busy ? 'Submitting…' : 'Submit UTR'}
      </button>
      <p className={styles.muted}>
        {view.utr.attempts_left} attempt{view.utr.attempts_left === 1 ? '' : 's'} left
      </p>
    </form>
  );
}

function SandboxControls({ orderNo, onDone }: { orderNo: string; onDone: (view: CheckoutView) => void }) {
  const [error, setError] = useState<string | null>(null);

  async function simulate(outcome: 'paid' | 'expired') {
    try {
      onDone(
        await apiFetch<CheckoutView>(`/checkout/${encodeURIComponent(orderNo)}/simulate`, {
          method: 'POST',
          body: JSON.stringify({ outcome }),
        }),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed.');
    }
  }

  return (
    <section className={`${styles.card} ${styles.sandboxControls}`}>
      <p className={styles.muted}>Simulate the result of this test payment:</p>
      <div className={styles.buttonRow}>
        <button className={styles.primary} type="button" onClick={() => void simulate('paid')}>
          Mark as paid
        </button>
        <button className={styles.secondary} type="button" onClick={() => void simulate('expired')}>
          Mark as expired
        </button>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

const STATUS_ICON = { success: 'check', error: 'alert', info: 'clock' } as const;

function Status({
  tone,
  title,
  children,
}: {
  tone: 'success' | 'error' | 'info';
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className={`${styles.status} ${styles[tone]}`}>
      <span className={styles.statusIcon} aria-hidden="true">
        <Icon name={STATUS_ICON[tone]} size={tone === 'success' ? 30 : 18} />
      </span>
      <div>
        <p className={styles.statusTitle}>{title}</p>
        <p>{children}</p>
      </div>
    </div>
  );
}

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0])
      .join('')
      .toUpperCase() || '₹'
  );
}

function Shell({ view, children }: { view?: CheckoutView; children: React.ReactNode }) {
  const paid = view?.status === 'paid';
  return (
    <main className={styles.page}>
      <div className={styles.frame}>
        <header className={`${styles.band} ${paid ? styles.bandPaid : ''}`}>
          <div className={styles.bandTop}>
            <span className={styles.secure}>
              <Icon name="lock" size={14} />
              Secure checkout
            </span>
            {view && <span className={styles.orderNo}>Order {view.order_no}</span>}
          </div>
          {view && (
            <div className={styles.merchant}>
              <span className={styles.merchantMark} aria-hidden="true">
                {paid ? <Icon name="check" size={24} /> : initials(view.merchant_name)}
              </span>
              <p className={styles.merchantName}>Pay {view.merchant_name}</p>
            </div>
          )}
        </header>
        <div className={styles.body}>{children}</div>
      </div>
      <p className={styles.footer}>
        <Icon name="shield" size={14} />
        Payments go directly to the merchant&apos;s account · Secured by SmartUPI
      </p>
    </main>
  );
}
