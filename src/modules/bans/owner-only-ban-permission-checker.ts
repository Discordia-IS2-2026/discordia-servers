import type { BanPermissionChecker, BanServerContext } from './ban-permission-checker.js';

// TODO(roles, Checkpoint 2): reemplazar por un checker basado en el permiso BAN_MEMBERS
// y la jerarquía de roles (el rol del objetivo debe ser estrictamente menor que el rol más alto del actor).
export class OwnerOnlyBanPermissionChecker implements BanPermissionChecker {
  async canBan(actorId: string, targetUserId: string, server: BanServerContext): Promise<boolean> {
    void targetUserId;
    return actorId === server.ownerId;
  }

  async canListBans(actorId: string, server: BanServerContext): Promise<boolean> {
    return actorId === server.ownerId;
  }

  async canRevoke(actorId: string, server: BanServerContext): Promise<boolean> {
    return actorId === server.ownerId;
  }
}
