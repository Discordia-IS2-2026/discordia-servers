-- Historial de resoluciones de un hilo (avisos del sistema dentro del hilo):
-- "X marcó el hilo como resuelto", "X destacó una respuesta", "X reabrió el hilo".
CREATE TYPE "ThreadResolutionKind" AS ENUM ('RESOLVED', 'ANSWER_ACCEPTED', 'REOPENED');

CREATE TABLE "ThreadResolutionEvent" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "kind" "ThreadResolutionKind" NOT NULL,
    "messageId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ThreadResolutionEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ThreadResolutionEvent_threadId_createdAt_idx" ON "ThreadResolutionEvent"("threadId", "createdAt");

ALTER TABLE "ThreadResolutionEvent"
    ADD CONSTRAINT "ThreadResolutionEvent_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "Channel"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
