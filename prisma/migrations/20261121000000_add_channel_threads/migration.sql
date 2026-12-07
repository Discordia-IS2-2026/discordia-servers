-- Hilos de Discord: un Channel de tipo THREAD cuelga de un canal TEXT.
-- Las columnas son nullable para no afectar a los canales existentes.
ALTER TYPE "ChannelType" ADD VALUE IF NOT EXISTS 'THREAD';

ALTER TABLE "Channel"
    ADD COLUMN "parentChannelId" TEXT,
    ADD COLUMN "ownerId" TEXT,
    ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "archivedAt" TIMESTAMP(3),
    ADD COLUMN "sourceMessageId" TEXT;

CREATE INDEX "Channel_parentChannelId_archived_idx" ON "Channel"("parentChannelId", "archived");

ALTER TABLE "Channel"
    ADD CONSTRAINT "Channel_parentChannelId_fkey"
    FOREIGN KEY ("parentChannelId") REFERENCES "Channel"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
