-- AlterTable
ALTER TABLE "Server" ADD COLUMN "suspendedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ServerSuspension" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "reason" VARCHAR(512) NOT NULL,
    "suspendedBy" TEXT NOT NULL,
    "suspendedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reactivatedBy" TEXT,
    "reactivatedAt" TIMESTAMP(3),

    CONSTRAINT "ServerSuspension_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServerSuspension_serverId_suspendedAt_id_idx" ON "ServerSuspension"("serverId", "suspendedAt", "id");

-- PostgreSQL-specific invariant: Prisma schema syntax cannot express a partial
-- unique index. Closed suspensions remain as history, while each server can
-- have at most one open suspension.
CREATE UNIQUE INDEX "ServerSuspension_one_open_per_server"
ON "ServerSuspension"("serverId")
WHERE "reactivatedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "ServerSuspension" ADD CONSTRAINT "ServerSuspension_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
