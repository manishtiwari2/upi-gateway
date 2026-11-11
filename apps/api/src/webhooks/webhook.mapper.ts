import type { WebhookDelivery, WebhookEndpoint, WebhookOutbox } from '@prisma/client';

/** Public shape of an endpoint. The secret (current or previous) is never part of it. */
export function toEndpointResponse(endpoint: WebhookEndpoint, now: Date = new Date()) {
  const overlapOpen = endpoint.previousSecretEnc !== null && (endpoint.previousSecretExpiresAt ?? 0) > now;
  return {
    id: endpoint.id,
    url: endpoint.url,
    environment: endpoint.environment.toLowerCase(),
    events: endpoint.events,
    description: endpoint.description,
    active: endpoint.active,
    // While set, deliveries carry two signatures (new and old secret) so the merchant can switch over.
    previous_secret_expires_at: overlapOpen ? endpoint.previousSecretExpiresAt : null,
    created_at: endpoint.createdAt,
    updated_at: endpoint.updatedAt,
  };
}

export type OutboxWithRefs = WebhookOutbox & {
  order: { orderNo: string } | null;
  endpoint: { environment: 'LIVE' | 'SANDBOX' };
};

/** One event for one endpoint, as shown in the delivery log. */
export function toEventResponse(row: OutboxWithRefs) {
  return {
    id: row.id,
    event_id: row.eventId,
    type: row.eventType,
    endpoint_id: row.webhookEndpointId,
    environment: row.endpoint.environment.toLowerCase(),
    order_no: row.order?.orderNo ?? null,
    status: row.status.toLowerCase(),
    attempts: row.attempts,
    next_attempt_at: row.status === 'PENDING' ? row.nextAttemptAt : null,
    delivered_at: row.deliveredAt,
    last_error: row.lastError,
    created_at: row.createdAt,
  };
}

export function toDeliveryResponse(delivery: WebhookDelivery) {
  return {
    attempt: delivery.attempt,
    success: delivery.success,
    response_code: delivery.responseCode,
    response_body: delivery.responseBody,
    error: delivery.errorLabel,
    duration_ms: delivery.durationMs,
    created_at: delivery.createdAt,
  };
}

export function toEventDetailResponse(row: OutboxWithRefs & { deliveries: WebhookDelivery[] }) {
  return {
    ...toEventResponse(row),
    payload: JSON.parse(row.body) as unknown,
    deliveries: row.deliveries.map(toDeliveryResponse),
  };
}
