-- The optional defaultRole relation shares Server.id with its composite FK.
-- Prisma 7.10 can omit the client-side uuid() default in that create path.
-- Keep TEXT identifiers and the existing FK; generate new UUIDs in PostgreSQL.
-- Existing identifiers, references and assignments are not changed.
ALTER TABLE "Server" ALTER COLUMN "id" SET DEFAULT (gen_random_uuid())::text;
