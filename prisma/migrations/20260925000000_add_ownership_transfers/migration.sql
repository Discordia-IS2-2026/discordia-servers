CREATE TYPE "OwnershipTransferStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED');

CREATE TABLE "OwnershipTransfer" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "fromOwnerId" TEXT NOT NULL,
    "toUserId" TEXT NOT NULL,
    "status" "OwnershipTransferStatus" NOT NULL DEFAULT 'PENDING',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "OwnershipTransfer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "OwnershipTransfer_toUserId_status_createdAt_idx"
ON "OwnershipTransfer"("toUserId", "status", "createdAt");

CREATE INDEX "OwnershipTransfer_fromOwnerId_status_createdAt_idx"
ON "OwnershipTransfer"("fromOwnerId", "status", "createdAt");

CREATE INDEX "OwnershipTransfer_serverId_status_idx"
ON "OwnershipTransfer"("serverId", "status");

-- PostgreSQL-specific invariant: Prisma schema syntax cannot currently express
-- a partial unique index. Resolved transfers remain as history, while each
-- server can have at most one PENDING transfer.
CREATE UNIQUE INDEX "OwnershipTransfer_one_pending_per_server"
ON "OwnershipTransfer"("serverId")
WHERE "status" = 'PENDING';

ALTER TABLE "OwnershipTransfer"
ADD CONSTRAINT "OwnershipTransfer_serverId_fkey"
FOREIGN KEY ("serverId") REFERENCES "Server"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
