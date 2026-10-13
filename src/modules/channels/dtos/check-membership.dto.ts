import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface CheckMembershipInput {
  channelId: string;
  userId: string;
}

export interface CheckMembershipResponseDto {
  allowed: boolean;
  /*Servidor al que pertenece el canal (lo usa Messaging para sus eventos). */
  serverId: string;
  /*tipo del canal; Voice exige 'VOICE'. */
  channelType: 'TEXT' | 'VOICE';
  /*permisos efectivos del usuario en el canal (vacío si no tiene acceso). */
  permissions: string[];
}
  
export const parseCheckMembership = (
  channelId: string | undefined,
  query: URLSearchParams,
): CheckMembershipInput => {
  if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
  if ([...query.keys()].some((key) => key !== 'userId')) {
    throw new BadRequestError('query contains unknown fields');
  }
  const userIds = query.getAll('userId');
  if (userIds.length !== 1 || !isUuid(userIds[0])) {
    throw new BadRequestError('userId must be a single UUID query parameter');
  }
  return { channelId, userId: userIds[0] };
};
