CREATE TABLE "UserModerationAction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "action" VARCHAR(32) NOT NULL,
    "actorId" TEXT,
    "reason" VARCHAR(512),
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "until" TIMESTAMP(3),
    CONSTRAINT "UserModerationAction_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UserModerationAction_userId_occurredAt_id_idx" ON "UserModerationAction"("userId", "occurredAt", "id");
CREATE INDEX "MembershipJoin_userId_joinedAt_id_idx" ON "MembershipJoin"("userId", "joinedAt", "id");
CREATE INDEX "ServerReport_targetUserId_createdAt_id_idx" ON "ServerReport"("targetUserId", "createdAt", "id");

-- Recover measures still stored; previously deleted measures cannot be reconstructed.
INSERT INTO "UserModerationAction" ("id", "userId", "serverId", "action", "actorId", "reason", "occurredAt")
SELECT gen_random_uuid()::text, "userId", "serverId", 'SERVER_BANNED', "bannedBy", "reason", "createdAt" FROM "ServerBan";
INSERT INTO "UserModerationAction" ("id", "userId", "serverId", "action", "actorId", "reason", "occurredAt", "until")
SELECT gen_random_uuid()::text, "userId", "serverId", 'TIMEOUT_APPLIED', "moderatorId", "reason", "updatedAt", "until" FROM "MemberTimeout";
