-- CreateEnum
CREATE TYPE "ServerReportTargetType" AS ENUM ('MESSAGE', 'USER');

-- CreateEnum
CREATE TYPE "ServerReportStatus" AS ENUM ('PENDING', 'RESOLVED', 'DISMISSED');

-- CreateTable
CREATE TABLE "ServerReport" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "targetType" "ServerReportTargetType" NOT NULL,
    "targetUserId" TEXT NOT NULL,
    "messageId" TEXT,
    "channelId" TEXT,
    "messageContent" VARCHAR(2000),
    "reason" VARCHAR(512) NOT NULL,
    "status" "ServerReportStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedBy" TEXT,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "ServerReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServerReport_serverId_status_createdAt_id_idx" ON "ServerReport"("serverId", "status", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "ServerReport" ADD CONSTRAINT "ServerReport_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- PostgreSQL-specific invariants: Prisma schema syntax cannot express them.
-- A member can have at most one PENDING report per message or user (CA 2).
-- Once a moderator resolves or dismisses it, the same member can report again.
CREATE UNIQUE INDEX "ServerReport_one_pending_per_reporter_target"
ON "ServerReport"("serverId", "reporterId", "targetType", (COALESCE("messageId", "targetUserId")))
WHERE "status" = 'PENDING';

-- A message report always points to its message and channel; a user report never does.
ALTER TABLE "ServerReport" ADD CONSTRAINT "ServerReport_target_shape_check" CHECK (
  ("targetType" = 'MESSAGE' AND "messageId" IS NOT NULL AND "channelId" IS NOT NULL)
  OR ("targetType" = 'USER' AND "messageId" IS NULL AND "channelId" IS NULL AND "messageContent" IS NULL)
);

-- Only closed reports carry who closed them and when.
ALTER TABLE "ServerReport" ADD CONSTRAINT "ServerReport_resolution_check" CHECK (
  ("status" = 'PENDING') = ("resolvedAt" IS NULL AND "resolvedBy" IS NULL)
);
