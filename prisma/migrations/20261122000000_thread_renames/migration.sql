-- Historial de renombres de hilos (avisos del sistema dentro del hilo).
CREATE TABLE "ThreadRename" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ThreadRename_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ThreadRename_threadId_createdAt_idx" ON "ThreadRename"("threadId", "createdAt");

ALTER TABLE "ThreadRename"
    ADD CONSTRAINT "ThreadRename_threadId_fkey"
    FOREIGN KEY ("threadId") REFERENCES "Channel"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
