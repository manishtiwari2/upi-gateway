-- AlterTable
ALTER TABLE "PaymentAccount" ADD COLUMN     "callbackToken" TEXT,
ADD COLUMN     "providerTestMode" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "PaymentAccount_callbackToken_key" ON "PaymentAccount"("callbackToken");
