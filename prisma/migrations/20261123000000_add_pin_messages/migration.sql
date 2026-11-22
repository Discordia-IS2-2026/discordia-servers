BEGIN;

-- PIN_MESSAGES: fijar y desfijar mensajes de un canal de texto (como en Discord).
-- Sin reescritura de datos: solo se amplía el catálogo de los CHECK.
ALTER TABLE "Role" DROP CONSTRAINT "Role_permissions_valid";
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'MANAGE_ROLES', 'CREATE_INVITES', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]);

ALTER TABLE "Server" DROP CONSTRAINT "Server_defaultPermissions_valid";
ALTER TABLE "Server" ADD CONSTRAINT "Server_defaultPermissions_valid"
CHECK ("defaultPermissions" <@ ARRAY['CREATE_INVITES', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]);

ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_allow_valid";
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_deny_valid";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_allow_valid"
CHECK ("allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]);
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_deny_valid"
CHECK ("deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]);

-- Solo los canales de texto admiten PIN_MESSAGES como override.
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_channel_type";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_channel_type"
CHECK (
  CASE "channelType"
    WHEN 'TEXT' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]
    WHEN 'VOICE' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE']::TEXT[]
  END
);

COMMIT;
