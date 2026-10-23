import type { PrismaClient } from '../../generated/prisma/client.js';
import { effectivePermissions } from '../roles/effective-permissions.js';
import { PERMISSION_CREATE_INVITES } from '../roles/permissions.js';
import { InvitationsTransactionRepository } from './invitations.repository.js';
import type {
  InvitePermissionChecker,
  InvitePermissionReader,
} from './invite-permission-checker.js';

export class PrismaInvitePermissionChecker implements InvitePermissionChecker {
  constructor(private readonly db: PrismaClient) {}

  async canGenerateInvite(
    userId: string,
    serverId: string,
    reader?: InvitePermissionReader,
  ): Promise<boolean> {
    const server = await (
      reader ?? new InvitationsTransactionRepository(this.db)
    ).findInviteAuthority(serverId, userId);
    if (!server) return false;
    if (server.ownerId === userId) return true;
    const membership = server.memberships[0];
    if (!membership) return false;
    return effectivePermissions({
      isOwner: false,
      roles: membership.roles.map(({ role }) => role),
      serverDefaults: server.defaultPermissions,
    }).includes(PERMISSION_CREATE_INVITES);
  }

  async canRevokeInvite(): Promise<boolean> {
    // Preserve the legacy dummy revocation policy. CREATE_INVITES does not grant revocation.
    return true;
  }
}
