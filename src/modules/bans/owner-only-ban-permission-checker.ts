import type {
  BanDecision,
  BanPermissionChecker,
  BanServerContext,
} from './ban-permission-checker.js';

/** Política previa a los roles: solo el owner modera. El default es RoleBanPermissionChecker. */
export class OwnerOnlyBanPermissionChecker implements BanPermissionChecker {
  async canBan(
    actorId: string,
    targetUserId: string,
    server: BanServerContext,
  ): Promise<BanDecision> {
    void targetUserId;
    return actorId === server.ownerId
      ? { allowed: true }
      : { allowed: false, reason: 'MISSING_PERMISSION' };
  }

  async canListBans(actorId: string, server: BanServerContext): Promise<boolean> {
    return actorId === server.ownerId;
  }

  async canRevoke(actorId: string, server: BanServerContext): Promise<boolean> {
    return actorId === server.ownerId;
  }
}
