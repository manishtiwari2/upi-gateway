-- CreateIndex
CREATE INDEX "Order_paymentAccountId_createdAt_idx" ON "Order"("paymentAccountId", "createdAt");

-- CreateIndex
CREATE INDEX "Order_merchantId_environment_createdAt_idx" ON "Order"("merchantId", "environment", "createdAt");
