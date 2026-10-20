BEGIN;

-- No data rewrites: expand server-level capabilities, preserve channel scopes.
ALTER TABLE "Role" DROP CONSTRAINT "Role_permissions_valid";
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'MANAGE_ROLES', 'CREATE_INVITES', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);

ALTER TABLE "Server" ADD CONSTRAINT "Server_defaultPermissions_valid"
CHECK ("defaultPermissions" <@ ARRAY['CREATE_INVITES', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);

-- These server capabilities cannot be channel overrides. Keep the existing
-- channel_type, disjunction, composite FKs and cascades unchanged.
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_allow_valid";
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_deny_valid";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_allow_valid"
CHECK ("allow" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_deny_valid"
CHECK ("deny" <@ ARRAY['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);

COMMIT;
