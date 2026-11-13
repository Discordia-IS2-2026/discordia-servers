import { PERMISSION_ADMINISTRATOR } from '../roles/permissions.js';
import { unionRolePermissions } from '../roles/role-permissions.js';
import type {
  ReportAuthorityReader,
  ReportPermissionChecker,
  ReportReviewerReader,
  ReportServerContext,
} from './report-permission-checker.js';

/**
 * Permisos de rol que habilitan revisar reportes. Hoy solo ADMINISTRATOR; para
 * sumar un permiso de moderación (p. ej. MODERATE_MEMBERS) alcanza con
 * agregarlo al catálogo de roles y a esta lista.
 */
export const REPORT_REVIEW_PERMISSIONS: readonly string[] = Object.freeze([
  PERMISSION_ADMINISTRATOR,
]);

/** Revisan el owner y los miembros con un rol que tenga alguno de esos permisos. */
export class RoleReportPermissionChecker implements ReportPermissionChecker {
  constructor(private readonly permissions: readonly string[] = REPORT_REVIEW_PERMISSIONS) {}

  async canReview(
    actorId: string,
    server: ReportServerContext,
    reader: ReportAuthorityReader,
  ): Promise<boolean> {
    if (actorId === server.ownerId) return true;
    const roles = await reader.findMemberRoles(server.id, actorId);
    return (
      roles !== null &&
      unionRolePermissions(roles).some((permission) => this.permissions.includes(permission))
    );
  }

  async reviewerIds(server: ReportServerContext, reader: ReportReviewerReader): Promise<string[]> {
    const members = await reader.findMemberIdsWithAnyPermission(server.id, this.permissions);
    return [...new Set([server.ownerId, ...members])];
  }
}
