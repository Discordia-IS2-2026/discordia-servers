-- CreateTable
-- Without a foreign key to "Server" on purpose: the server row is deleted
-- physically and the audit record has to outlive it.
CREATE TABLE "StaffServerDeletion" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "serverName" VARCHAR(100) NOT NULL,
    "ownerId" TEXT NOT NULL,
    "reason" VARCHAR(512) NOT NULL,
    "deletedBy" TEXT NOT NULL,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffServerDeletion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StaffServerDeletion_deletedAt_id_idx" ON "StaffServerDeletion"("deletedAt", "id");

-- CreateIndex
CREATE INDEX "StaffServerDeletion_serverId_idx" ON "StaffServerDeletion"("serverId");
