BEGIN;

-- MANAGE_MESSAGES: eliminar mensajes de cualquier miembro en un canal de texto (como
-- en Discord). Se concede con un rol o con un override de TEXT; como MANAGE_EMOJIS, no
-- entra en defaultPermissions, así que el CHECK de Server no cambia. Sin reescritura de
-- datos: solo se amplía el catálogo de los CHECK. Ningún rol existente lo recibe.
ALTER TABLE "Role" DROP CONSTRAINT "Role_permissions_valid";
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'MANAGE_ROLES', 'CREATE_INVITES', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES', 'MANAGE_MESSAGES', 'MANAGE_EMOJIS']::TEXT[]);

ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_allow_valid";
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_deny_valid";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_allow_valid"
CHECK ("allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES', 'MANAGE_MESSAGES']::TEXT[]);
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_deny_valid"
CHECK ("deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES', 'MANAGE_MESSAGES']::TEXT[]);

-- Solo los canales de texto admiten MANAGE_MESSAGES como override (igual que fijar).
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_channel_type";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_channel_type"
CHECK (
  CASE "channelType"
    WHEN 'TEXT' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES', 'MANAGE_MESSAGES']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES', 'MANAGE_MESSAGES']::TEXT[]
    WHEN 'VOICE' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
  END
);

COMMIT;
