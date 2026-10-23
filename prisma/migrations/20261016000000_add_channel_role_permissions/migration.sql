-- Composite foreign keys ensure both resources belong to the same server.
CREATE UNIQUE INDEX "Channel_id_serverId_key" ON "Channel"("id", "serverId");
CREATE UNIQUE INDEX "Role_id_serverId_key" ON "Role"("id", "serverId");

CREATE TABLE "ChannelRolePermission" (
    "channelId" TEXT NOT NULL,
    "roleId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "allow" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "deny" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    CONSTRAINT "ChannelRolePermission_pkey" PRIMARY KEY ("channelId", "roleId"),
    -- Keep catalog checks aligned with VALID_PERMISSIONS in roles/permissions.ts.
    CONSTRAINT "ChannelRolePermission_allow_valid" CHECK ("allow" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE']::TEXT[]),
    CONSTRAINT "ChannelRolePermission_deny_valid" CHECK ("deny" <@ ARRAY['ADMINISTRATOR', 'VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE']::TEXT[]),
    CONSTRAINT "ChannelRolePermission_disjoint" CHECK (NOT ("allow" && "deny"))
);

CREATE INDEX "ChannelRolePermission_roleId_serverId_idx" ON "ChannelRolePermission"("roleId", "serverId");
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_channelId_serverId_fkey"
FOREIGN KEY ("channelId", "serverId") REFERENCES "Channel"("id", "serverId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChannelRolePermission" ADD CONSTRAINT "ChannelRolePermission_roleId_serverId_fkey"
FOREIGN KEY ("roleId", "serverId") REFERENCES "Role"("id", "serverId") ON DELETE CASCADE ON UPDATE CASCADE;
