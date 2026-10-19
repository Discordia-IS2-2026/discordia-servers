-- CA2: los permisos base de todo miembro (equivalente a @everyone) incluyen
-- las capacidades basicas ademas de MENTION_ROLES. Sin VIEW_CHANNEL, un
-- miembro sin roles no puede abrir canales: check-membership responde
-- allowed=false y Messaging rechaza historial/WS con 403.
--
-- 1) Cambia el default para servidores nuevos.
-- 2) Backfill de los servidores existentes: conserva lo que ya tuvieran
--    (incluido MENTION_ROLES revocado) y agrega los basicos que falten.
--    El orden alfabetico mantiene el resultado estable.
ALTER TABLE "Server" ALTER COLUMN "defaultPermissions" SET DEFAULT
  ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES']::TEXT[];

UPDATE "Server"
SET "defaultPermissions" = ARRAY(
  SELECT DISTINCT permission
  FROM unnest(
    "defaultPermissions" || ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE']::TEXT[]
  ) AS permission
  ORDER BY permission
);
