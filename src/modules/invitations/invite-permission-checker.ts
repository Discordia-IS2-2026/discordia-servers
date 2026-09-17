export interface InvitePermissionChecker {
  canGenerateInvite(userId: string, serverId: string): Promise<boolean>;
  canRevokeInvite(userId: string, serverId: string): Promise<boolean>;
}
