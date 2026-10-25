export interface BanServerContext {
  id: string;
  ownerId: string;
}

/** Roles de un miembro dentro del servidor; null si no tiene Membership. */
export type BanMemberRoles = { position: number; permissions: string[] }[] | null;

/**
 * Lectura de roles para autorizar. El servicio pasa el repositorio de su
 * transacción, así la decisión sale de la misma foto que el veto.
 */
export interface BanAuthorityReader {
  findMemberRoles(serverId: string, userId: string): Promise<BanMemberRoles>;
}

export type BanDenialReason = 'MISSING_PERMISSION' | 'INSUFFICIENT_ROLE_HIERARCHY';

export type BanDecision = { allowed: true } | { allowed: false; reason: BanDenialReason };

export interface BanPermissionChecker {
  // También debe rechazar objetivos con un rol igual o superior al del actor.
  canBan(
    actorId: string,
    targetUserId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<BanDecision>;
  canListBans(
    actorId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<boolean>;
  canRevoke(
    actorId: string,
    server: BanServerContext,
    reader: BanAuthorityReader,
  ): Promise<boolean>;
}
