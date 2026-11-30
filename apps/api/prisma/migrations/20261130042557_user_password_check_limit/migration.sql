-- AlterTable
ALTER TABLE "User" ADD COLUMN     "passwordCheckFailCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "passwordCheckWindowStart" TIMESTAMP(3);
