-- CreateEnum
CREATE TYPE "ServerBoostStatus" AS ENUM ('PENDING', 'ACTIVE', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "ServerBoost" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "ServerBoostStatus" NOT NULL DEFAULT 'PENDING',
    "pricePoints" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activatedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),

    CONSTRAINT "ServerBoost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServerBoost_serverId_status_idx" ON "ServerBoost"("serverId", "status");

-- CreateIndex
CREATE INDEX "ServerBoost_userId_status_idx" ON "ServerBoost"("userId", "status");

-- AddForeignKey
ALTER TABLE "ServerBoost" ADD CONSTRAINT "ServerBoost_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
