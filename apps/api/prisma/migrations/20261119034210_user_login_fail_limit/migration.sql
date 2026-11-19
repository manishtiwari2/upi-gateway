-- AlterTable
ALTER TABLE "User" ADD COLUMN     "loginFailCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "loginFailWindowStart" TIMESTAMP(3);
