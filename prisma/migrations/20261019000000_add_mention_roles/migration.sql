-- CA2 (mención a roles): nuevo permiso MENTION_ROLES en el catálogo.
--
-- 1) `Server.defaultPermissions`: permisos que todo miembro del servidor tiene
--    sin necesidad de rol (equivalente al rol `@everyone` de Discord). El valor
--    inicial es DEFAULT_MEMBER_PERMISSIONS en src/modules/roles/permissions.ts.
--    Los servidores existentes quedan con el mismo default por la cláusula
--    DEFAULT de la columna (no se reescriben filas).
-- 2) Se amplían los tres CHECK que validan el catálogo de permisos
--    (Role_permissions_valid, ChannelRolePermission_{allow,deny}_valid) para
--    aceptar MENTION_ROLES. Ningún permiso histórico se borra ni se reescribe.
--
-- Keep aligned with VALID_PERMISSIONS in src/modules/roles/permissions.ts.
ALTER TABLE "Server" ADD COLUMN "defaultPermissions" TEXT[] NOT NULL
  DEFAULT ARRAY['MENTION_ROLES']::TEXT[];

ALTER TABLE "Role" DROP CONSTRAINT "Role_permissions_valid";
ALTER TABLE "Role" ADD CONSTRAINT "Role_permissions_valid"
CHECK ("permissions" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES']::TEXT[]);

ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_allow_valid";
ALTER TABLE "ChannelRolePermission" DROP CONSTRAINT "ChannelRolePermission_deny_valid";
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_allow_valid"
CHECK ("allow" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES']::TEXT[]);
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_deny_valid"
CHECK ("deny" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES']::TEXT[]);
