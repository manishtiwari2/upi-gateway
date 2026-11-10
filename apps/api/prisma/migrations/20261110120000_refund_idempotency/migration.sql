-- AlterTable
ALTER TABLE "Refund" ADD COLUMN     "idempotencyKey" TEXT NOT NULL,
ADD COLUMN     "lastCheckedAt" TIMESTAMP(3),
ADD COLUMN     "sentAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Refund_status_lastCheckedAt_idx" ON "Refund"("status", "lastCheckedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Refund_orderId_idempotencyKey_key" ON "Refund"("orderId", "idempotencyKey");
