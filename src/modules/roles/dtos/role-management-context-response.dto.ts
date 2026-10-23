import type { RoleResponseDto } from './role-response.dto.js';

export interface RoleManagementContextResponseDto {
  serverId: string;
  defaultRoleId: string | null;
  actor: {
    isOwner: boolean;
    hasAdministratorRole: boolean;
    hasManageRolesPermission: boolean;
    highestRolePosition: number | null;
    canCreateRoles: boolean;
    grantablePermissions: string[];
    /** Sparse allowed slots, descending. Empty when no actual permutation is possible. */
    reorderablePositions: number[];
  };
  roles: (RoleResponseDto & {
    assignedToActor: boolean;
    capabilities: {
      canEditPermissions: boolean;
      selectablePermissions: string[];
      requiredPermissions: string[];
      /** Role eligibility only; the recipient must still be authorized separately. */
      canAssignToEligibleMembers: boolean;
      canRemoveFromEligibleMembers: boolean;
      canReorder: boolean;
    };
  })[];
}
