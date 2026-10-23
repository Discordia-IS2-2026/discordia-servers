BEGIN;

-- Higher position = higher authority. Resolve historical ties by id ASC.
-- Preserve each server's relative position order; normalize gaps and negatives.
WITH ranked AS (
  SELECT id, (row_number() OVER (PARTITION BY "serverId" ORDER BY position ASC, id ASC) - 1)::INTEGER AS position
  FROM "Role"
)
UPDATE "Role" r SET position = ranked.position FROM ranked
WHERE r.id = ranked.id AND r.position IS DISTINCT FROM ranked.position;

ALTER TABLE "Role" ADD CONSTRAINT "Role_position_nonnegative" CHECK (position >= 0);
-- Deferred until commit so one atomic permutation may temporarily reuse positions.
-- Prisma's @@unique documents the key, but deferral is maintained in SQL.
ALTER TABLE "Role" ADD CONSTRAINT "Role_serverId_position_key"
UNIQUE ("serverId", position) DEFERRABLE INITIALLY DEFERRED;
DROP INDEX "Role_serverId_position_idx";

COMMIT;
