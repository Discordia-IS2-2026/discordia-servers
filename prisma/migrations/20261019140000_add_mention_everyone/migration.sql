-- CA3 (mención a todo el servidor): nuevo permiso MENTION_EVERYONE en el catálogo.
-- Sigue el mismo patrón que CA2/MENTION_ROLES: se recrean los CHECK para que
-- PostgreSQL acepte el permiso en Role.permissions y en los overrides de canal.
-- No se agrega a Server.defaultPermissions: es opt-in (el owner/ADMINISTRATOR lo
-- concede desde los defaults o asignándolo a un rol).
--
-- Keep aligned with VALID_PERMISSIONS in src/modules/roles/permissions.ts.
ALTER TABLE "Role" DROP CONSTRAINT "Role_permissions_valid";
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);

ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_allow_valid";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_allow_valid"
CHECK ("allow" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);

ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_deny_valid";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_deny_valid"
CHECK ("deny" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES', 'MENTION_EVERYONE']::TEXT[]);
