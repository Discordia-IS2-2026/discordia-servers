CREATE TABLE "ServerCreation" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServerCreation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ServerCreation_createdAt_idx" ON "ServerCreation"("createdAt");

-- Existing servers predate this audit table. Already-deleted servers cannot be recovered.
INSERT INTO "ServerCreation" ("id", "createdAt")
SELECT "id", "createdAt" FROM "Server";
