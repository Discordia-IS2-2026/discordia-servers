export interface ReportServerContext {
  id: string;
  ownerId: string;
}

/** Roles de un miembro dentro del servidor; null si no tiene Membership. */
export type ReportMemberRoles = { permissions: string[] }[] | null;

/**
 * Lectura de roles para autorizar. El servicio pasa el repositorio de su
 * transacción, así la decisión sale de la misma foto que el cambio.
 */
export interface ReportAuthorityReader {
  findMemberRoles(serverId: string, userId: string): Promise<ReportMemberRoles>;
}

/** Para calcular a quién avisar; solo dentro de la transacción que registra el evento. */
export interface ReportReviewerReader extends ReportAuthorityReader {
  /** Miembros con al menos un rol del servidor que tenga alguno de esos permisos. */
  findMemberIdsWithAnyPermission(
    serverId: string,
    permissions: readonly string[],
  ): Promise<string[]>;
}

/**
 * Quién revisa los reportes de un servidor. Toda la política vive acá: los
 * endpoints y el aviso en tiempo real (reviewerIds) usan la misma, así que
 * cambiar quién modera es cambiar solo la implementación.
 */
export interface ReportPermissionChecker {
  canReview(
    actorId: string,
    server: ReportServerContext,
    reader: ReportAuthorityReader,
  ): Promise<boolean>;
  /** Todos los que pueden revisar: los destinatarios del aviso en tiempo real. */
  reviewerIds(server: ReportServerContext, reader: ReportReviewerReader): Promise<string[]>;
}
