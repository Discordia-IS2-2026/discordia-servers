-- Aislamiento temporal de miembros (timeout). Una fila por (servidor, usuario);
-- vigente mientras "until" sea futuro. Sin FK a Membership: sobrevive a irse y
-- volver al servidor. Se borra junto con el servidor.

-- CreateTable
CREATE TABLE "MemberTimeout" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "until" TIMESTAMP(3) NOT NULL,
    "moderatorId" TEXT NOT NULL,
    "reason" VARCHAR(512),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MemberTimeout_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MemberTimeout_serverId_userId_key" ON "MemberTimeout"("serverId", "userId");

-- AddForeignKey
ALTER TABLE "MemberTimeout" ADD CONSTRAINT "MemberTimeout_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
