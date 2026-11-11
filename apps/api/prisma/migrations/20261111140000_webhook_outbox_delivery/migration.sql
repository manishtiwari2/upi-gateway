-- DropIndex
DROP INDEX "WebhookOutbox_eventId_key";

-- DropIndex
DROP INDEX "WebhookDelivery_outboxId_idx";

-- AlterTable
ALTER TABLE "WebhookEndpoint" ADD COLUMN     "description" TEXT,
ADD COLUMN     "events" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "previousSecretEnc" TEXT,
ADD COLUMN     "previousSecretExpiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "WebhookOutbox" DROP COLUMN "payload",
ADD COLUMN     "body" TEXT NOT NULL,
ADD COLUMN     "deliveredAt" TIMESTAMP(3),
ADD COLUMN     "lastError" TEXT,
ADD COLUMN     "lockedUntil" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "WebhookOutbox_webhookEndpointId_createdAt_idx" ON "WebhookOutbox"("webhookEndpointId", "createdAt");

-- CreateIndex
CREATE INDEX "WebhookOutbox_orderId_idx" ON "WebhookOutbox"("orderId");

-- CreateIndex
CREATE INDEX "WebhookOutbox_status_updatedAt_idx" ON "WebhookOutbox"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookOutbox_eventId_webhookEndpointId_key" ON "WebhookOutbox"("eventId", "webhookEndpointId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_outboxId_attempt_key" ON "WebhookDelivery"("outboxId", "attempt");
