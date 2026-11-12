ALTER TABLE "MembershipJoin" ADD COLUMN "leftAt" TIMESTAMP(3);

-- Departure timestamps from before this migration cannot be reconstructed.
-- Mark already-departed joins as closed at their join time so they do not
-- incorrectly appear active in historical daily snapshots.
UPDATE "MembershipJoin" AS j SET "leftAt" = j."joinedAt"
WHERE NOT EXISTS (SELECT 1 FROM "Membership" AS m WHERE m."id" = j."id");

CREATE FUNCTION record_membership_leave() RETURNS trigger AS $$
BEGIN
  UPDATE "MembershipJoin" SET "leftAt" = clock_timestamp()
  WHERE "id" = OLD."id" AND "leftAt" IS NULL;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER membership_leave_activity AFTER DELETE ON "Membership"
FOR EACH ROW EXECUTE FUNCTION record_membership_leave();
