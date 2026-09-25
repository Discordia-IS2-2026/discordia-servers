ALTER TABLE "OutboxEvent" ADD COLUMN "occurredAt" TIMESTAMP(3);

UPDATE "OutboxEvent" SET "occurredAt" = "createdAt";

ALTER TABLE "OutboxEvent" ALTER COLUMN "occurredAt" SET NOT NULL;
