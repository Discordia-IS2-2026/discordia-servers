export interface InvitePermissionReader {
  findInviteAuthority(
    serverId: string,
    userId: string,
  ): Promise<{
    ownerId: string;
    defaultPermissions: string[];
    memberships: { roles: { role: { permissions: string[] } }[] }[];
  } | null>;
}

export interface InvitePermissionChecker {
  canGenerateInvite(
    userId: string,
    serverId: string,
    reader?: InvitePermissionReader,
  ): Promise<boolean>;
  canRevokeInvite(userId: string, serverId: string): Promise<boolean>;
}
