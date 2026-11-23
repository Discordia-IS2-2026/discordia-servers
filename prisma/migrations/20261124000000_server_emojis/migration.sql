BEGIN;

-- MANAGE_EMOJIS: cargar y eliminar emojis personalizados del servidor. Es un
-- permiso administrativo: se concede con un rol, no entra en defaultPermissions
-- ni en los overrides de canal, así que solo se amplía el CHECK de Role.
ALTER TABLE "Role" DROP CONSTRAINT "Role_permissions_valid";
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'MANAGE_ROLES', 'CREATE_INVITES', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES', 'MANAGE_EMOJIS']::TEXT[]);

-- CreateTable
CREATE TABLE "ServerEmoji" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "name" VARCHAR(32) NOT NULL,
    "objectKey" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "animated" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" TEXT,

    CONSTRAINT "ServerEmoji_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ServerEmoji_objectKey_key" ON "ServerEmoji"("objectKey");

-- CreateIndex
CREATE INDEX "ServerEmoji_serverId_createdAt_id_idx" ON "ServerEmoji"("serverId", "createdAt", "id");

-- AddForeignKey
ALTER TABLE "ServerEmoji" ADD CONSTRAINT "ServerEmoji_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- PostgreSQL-specific invariants: Prisma schema syntax cannot express them.
-- Dos emojis activos del mismo servidor no pueden llamarse igual (sin distinguir
-- mayúsculas). Uno eliminado libera el nombre.
CREATE UNIQUE INDEX "ServerEmoji_active_name_per_server"
ON "ServerEmoji"("serverId", LOWER("name"))
WHERE "deletedAt" IS NULL;

-- Las reglas de la carga (CA1/CA2), también acá por si alguien escribe por fuera.
ALTER TABLE "ServerEmoji" ADD CONSTRAINT "ServerEmoji_name_format"
CHECK ("name" ~ '^[A-Za-z0-9_]{2,32}$');
ALTER TABLE "ServerEmoji" ADD CONSTRAINT "ServerEmoji_file_valid"
CHECK ("contentType" IN ('image/png', 'image/webp', 'image/gif') AND "sizeBytes" > 0 AND "sizeBytes" <= 5242880);
ALTER TABLE "ServerEmoji" ADD CONSTRAINT "ServerEmoji_deletion_check"
CHECK (("deletedAt" IS NULL) = ("deletedBy" IS NULL));

COMMIT;
