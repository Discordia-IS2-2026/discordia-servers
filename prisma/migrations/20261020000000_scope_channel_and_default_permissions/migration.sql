BEGIN;

-- Historical correction only: ordinary defaults and their order are preserved.
UPDATE "Server" SET "defaultPermissions" = array_remove("defaultPermissions", 'ADMINISTRATOR')
WHERE "defaultPermissions" @> ARRAY['ADMINISTRATOR']::TEXT[];
ALTER TABLE "Server" ADD CONSTRAINT "Server_defaultPermissions_no_administrator"
CHECK (NOT ("defaultPermissions" @> ARRAY['ADMINISTRATOR']::TEXT[]));

-- Keep compatible settings even if they oppose the legacy incompatible one.
-- Retain empty rows. De-duplicate conversions without changing first-seen order.
WITH translated AS (
  SELECT p."channelId", p."roleId", p."allow", p."deny",
    CASE c.type WHEN 'TEXT' THEN 'SEND_MESSAGES' ELSE 'CONNECT_VOICE' END AS compatible,
    CASE c.type WHEN 'TEXT' THEN 'CONNECT_VOICE' ELSE 'SEND_MESSAGES' END AS incompatible,
    CASE c.type WHEN 'TEXT' THEN ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
      ELSE ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE']::TEXT[] END AS applicable
  FROM "ChannelRolePermission" p JOIN "Channel" c ON c.id = p."channelId"
), corrected AS (
  SELECT "channelId", "roleId",
    ARRAY(SELECT normalized FROM (
      SELECT CASE WHEN permission = incompatible THEN compatible ELSE permission END AS normalized, ordinal
      FROM unnest("allow") WITH ORDINALITY AS entries(permission, ordinal)
      WHERE permission = ANY(applicable)
        OR (permission = incompatible AND NOT (compatible = ANY("allow" || "deny")))
    ) entries GROUP BY normalized ORDER BY min(ordinal)) AS "allow",
    ARRAY(SELECT normalized FROM (
      SELECT CASE WHEN permission = incompatible THEN compatible ELSE permission END AS normalized, ordinal
      FROM unnest("deny") WITH ORDINALITY AS entries(permission, ordinal)
      WHERE permission = ANY(applicable)
        OR (permission = incompatible AND NOT (compatible = ANY("allow" || "deny")))
    ) entries GROUP BY normalized ORDER BY min(ordinal)) AS "deny"
  FROM translated
)
UPDATE "ChannelRolePermission" p SET "allow" = c."allow", "deny" = c."deny"
FROM corrected c WHERE p."channelId" = c."channelId" AND p."roleId" = c."roleId"
AND (p."allow" IS DISTINCT FROM c."allow" OR p."deny" IS DISTINCT FROM c."deny");

-- Type is an internal persistence discriminator, structurally bound to Channel.
ALTER TABLE "ChannelRolePermission" ADD COLUMN "channelType" "ChannelType";
UPDATE "ChannelRolePermission" p SET "channelType" = c.type
FROM "Channel" c WHERE c.id = p."channelId";
ALTER TABLE "ChannelRolePermission" ALTER COLUMN "channelType" SET NOT NULL;
CREATE UNIQUE INDEX "Channel_id_serverId_type_key" ON "Channel" (id, "serverId", type);
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_channelId_serverId_fkey";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_channelId_serverId_channelType_fkey"
FOREIGN KEY ("channelId", "serverId", "channelType") REFERENCES "Channel" (id, "serverId", type)
ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep the existing catalog/disjunction CHECKs and the Role composite FK.
-- A Channel.type change cascades to channelType and fails atomically if invalid.
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_channel_type"
CHECK (
  CASE "channelType"
    WHEN 'TEXT' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
    WHEN 'VOICE' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE']::TEXT[]
  END
);

COMMIT;
