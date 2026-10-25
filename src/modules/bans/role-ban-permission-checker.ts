import { hasAdministratorRole } from '../roles/effective-permissions.js';
import { highestRolePosition } from '../roles/role-hierarchy.js';
import type {
  BanAuthorityReader,
  BanDecision,
  BanPermissionChecker,
  BanServerContext,
} from './ban-permission-checker.js';

/**
 * Moderan el owner y los miembros con un rol que tenga ADMINISTRATOR. Un
 * administrador solo veta a quien tenga un rol más alto estrictamente menor que
 * el suyo: no a otro administrador de su mismo nivel ni a alguien por encima.
 * Un objetivo sin roles (o que ya no es miembro) queda por debajo de cualquier rol.
 * Las invariantes que no dependen de roles (no vetarse, no vetar al owner) las
 * aplica BansService.
 */
export class RoleBanPermissionChecker implements BanPermissionChecker {
  async canBan(
    actorId: string,
    targetUserId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<BanDecision> {
    if (actorId === server.ownerId) return { allowed: true };
    const actorRoles = await this.administratorRoles(actorId, server, reader);
    if (!actorRoles) return { allowed: false, reason: 'MISSING_PERMISSION' };
    if (targetUserId === server.ownerId) {
      return { allowed: false, reason: 'INSUFFICIENT_ROLE_HIERARCHY' };
    }

    const targetRoles = (await reader.findMemberRoles(server.id, targetUserId)) ?? [];
    const actorPosition = highestRolePosition(actorRoles)!;
    const targetPosition = highestRolePosition(targetRoles) ?? -1;
    return targetPosition < actorPosition
      ? { allowed: true }
      : { allowed: false, reason: 'INSUFFICIENT_ROLE_HIERARCHY' };
  }

  async canListBans(
    actorId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<boolean> {
    return this.isModerator(actorId, server, reader);
  }

  async canRevoke(
    actorId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<boolean> {
    return this.isModerator(actorId, server, reader);
  }

  private async isModerator(
    actorId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<boolean> {
    return (
      actorId === server.ownerId ||
      (await this.administratorRoles(actorId, server, reader)) !== null
    );
  }

  /** Roles del actor si es miembro y alguno tiene ADMINISTRATOR; si no, null. */
  private async administratorRoles(
    actorId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ) {
    const roles = await reader.findMemberRoles(server.id, actorId);
    return roles && roles.length > 0 && hasAdministratorRole(roles) ? roles : null;
  }
}
