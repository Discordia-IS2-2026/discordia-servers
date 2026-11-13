CREATE TABLE "MembershipJoin" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MembershipJoin_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MembershipJoin_serverId_joinedAt_idx" ON "MembershipJoin"("serverId", "joinedAt");

ALTER TABLE "MembershipJoin" ADD CONSTRAINT "MembershipJoin_serverId_fkey"
  FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE FUNCTION record_membership_join() RETURNS trigger AS $$
BEGIN
  INSERT INTO "MembershipJoin" ("id", "serverId", "userId", "joinedAt")
  VALUES (NEW."id", NEW."serverId", NEW."userId", NEW."joinedAt");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER membership_join_activity AFTER INSERT ON "Membership"
FOR EACH ROW EXECUTE FUNCTION record_membership_join();

-- Before this migration, only current memberships can be backfilled.
INSERT INTO "MembershipJoin" ("id", "serverId", "userId", "joinedAt")
SELECT "id", "serverId", "userId", "joinedAt" FROM "Membership"
ON CONFLICT ("id") DO NOTHING;
