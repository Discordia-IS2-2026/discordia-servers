BEGIN;

-- Chat de texto en los canales de voz (como en Discord): los overrides de VOICE
-- admiten también enviar mensajes y mencionar. Fijar sigue siendo solo de TEXT.
-- Sin reescritura de datos: solo se amplía el CHECK por tipo de canal.
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_channel_type";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_channel_type"
CHECK (
  CASE "channelType"
    WHEN 'TEXT' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE', 'PIN_MESSAGES']::TEXT[]
    WHEN 'VOICE' THEN "allow" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
      AND "deny" <@ ARRAY['VIEW_CHANNEL', 'CONNECT_VOICE', 'SEND_MESSAGES', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]
  END
);

COMMIT;
