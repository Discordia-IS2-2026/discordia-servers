import type { InvitePermissionChecker } from './invite-permission-checker.js';

// Temporary implementation. Replace it when roles and permissions are available.
export class AllowAllInvitePermissionChecker implements InvitePermissionChecker {
  async canGenerateInvite(userId: string, serverId: string): Promise<boolean> {
    void userId;
    void serverId;
    return true;
  }

  async canRevokeInvite(userId: string, serverId: string): Promise<boolean> {
    void userId;
    void serverId;
    return true;
  }
}
