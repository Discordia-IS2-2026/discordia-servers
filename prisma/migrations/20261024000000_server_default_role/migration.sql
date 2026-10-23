-- Existing servers remain unconfigured. This is not Server.defaultPermissions.
ALTER TABLE "Server" ADD COLUMN "defaultRoleId" TEXT;

-- MATCH SIMPLE permits NULL; otherwise (role id, server id) must match.
-- NO ACTION rejects deletion of a selected role, but permits deleting the whole
-- server together with its cascading roles in one statement (unlike RESTRICT).
ALTER TABLE "Server" ADD CONSTRAINT "Server_defaultRoleId_id_fkey"
FOREIGN KEY ("defaultRoleId", "id") REFERENCES "Role" ("id", "serverId")
ON DELETE NO ACTION ON UPDATE NO ACTION;
