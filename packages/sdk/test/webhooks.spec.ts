import { buildWebhookSignatureHeader } from '../../shared/src/webhook-signature';
import { SmartUpiError } from '../src';
import { jsonResponse, makeClient, mockFetch } from './helpers';

const SECRET = 'whsec_test_secret';
const body = JSON.stringify({ id: 'evt_1', type: 'order.paid', data: { order: { order_no: 'TST1' } } });
const now = () => Math.floor(Date.now() / 1000);
const signed = (secrets: string[], timestamp = now()) => ({
  'webhook-signature': buildWebhookSignatureHeader(secrets, timestamp, body),
});

describe('webhooks', () => {
  const { webhooks } = makeClient(mockFetch(jsonResponse(200)).fetch);

  it('accepts a valid signature (string or bytes)', () => {
    expect(webhooks.verify(body, signed([SECRET]), SECRET)).toBe(true);
    expect(webhooks.verify(new TextEncoder().encode(body), signed([SECRET]), SECRET)).toBe(true);
  });

  it('rejects a wrong secret, a changed body and an old timestamp', () => {
    expect(webhooks.verify(body, signed(['whsec_other']), SECRET)).toBe(false);
    expect(webhooks.verify(body + ' ', signed([SECRET]), SECRET)).toBe(false);
    expect(webhooks.verify(body, signed([SECRET], now() - 600), SECRET)).toBe(false);
    expect(webhooks.verify(body, {}, SECRET)).toBe(false);
  });

  it('accepts either secret during a rotation', () => {
    expect(webhooks.verify(body, signed(['whsec_new', 'whsec_old']), ['whsec_old'])).toBe(true);
  });

  it('honours a custom tolerance', () => {
    expect(webhooks.verify(body, signed([SECRET], now() - 600), SECRET, { toleranceSec: 900 })).toBe(true);
  });

  it('constructEvent returns the parsed event only when verified', () => {
    expect(webhooks.constructEvent(body, signed([SECRET]), SECRET)).toMatchObject({ id: 'evt_1', type: 'order.paid' });
    expect(() => webhooks.constructEvent(body, signed(['whsec_other']), SECRET)).toThrow(SmartUpiError);
  });
});
