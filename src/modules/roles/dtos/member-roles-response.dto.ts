import type { AssignmentUnavailableReason } from '../role-hierarchy.js';

export type MemberRoleUnavailableReason =
  AssignmentUnavailableReason | 'ROLE_ALREADY_ASSIGNED' | 'ROLE_NOT_ASSIGNED';

/** Recipient-specific UI hints; PUT/DELETE always revalidate authorization. */
export interface MemberRolesResponseDto {
  serverId: string;
  membershipId: string;
  roles: {
    roleId: string;
    name: string;
    position: number;
    assigned: boolean;
    canAssign: boolean;
    canRemove: boolean;
    assignUnavailableReason: MemberRoleUnavailableReason | null;
    removeUnavailableReason: MemberRoleUnavailableReason | null;
  }[];
}
