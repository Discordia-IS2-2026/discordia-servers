import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import {
  parseListMembers,
  type ListMembersResponseDto,
} from '../../memberships/dtos/list-members.dto.js';

export interface ListRoleMembersResponseDto extends ListMembersResponseDto {
  /** All direct assignments, not just those after the cursor. */
  total: number;
}

export const parseListRoleMembers = (
  serverId: string | undefined,
  roleId: string | undefined,
  query: URLSearchParams,
) => {
  const parsed = parseListMembers(serverId, query);
  if (!isUuid(roleId)) throw new BadRequestError('roleId must be a UUID');
  return { ...parsed, roleId };
};
