-- Hilos resueltos (estilo Stack Overflow): quien inició el hilo lo marca como
-- resuelto y puede destacar el mensaje que lo resolvió.
ALTER TABLE "Channel"
    ADD COLUMN "resolved" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "resolvedAt" TIMESTAMP(3),
    ADD COLUMN "acceptedMessageId" TEXT;
