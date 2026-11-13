import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

/**
 * Tope de ids por request. Entra en el límite de 16 KiB del body (cada UUID son
 * ~39 bytes en JSON) y acota el `IN` de la query; el caller parte en lotes.
 */
export const MAX_VISIBILITY_USER_IDS = 400;

export interface ChannelVisibilityInput {
  channelId: string;
  /** Deduplicados y en minúscula. */
  userIds: string[];
}

export interface ChannelVisibilityResponseDto {
  channelId: string;
  serverId: string;
  /** Los `userIds` pedidos que tienen VIEW_CHANNEL en el canal. */
  visibleUserIds: string[];
}

export const parseChannelVisibility = (
  channelId: string | undefined,
  body: unknown,
): ChannelVisibilityInput => {
  if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestError('body must be a JSON object');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'userIds'))
    throw new BadRequestError('body contains unknown fields');
  if (!Array.isArray(data.userIds) || !data.userIds.every(isUuid))
    throw new BadRequestError('userIds must be an array of UUIDs');
  const userIds = [...new Set(data.userIds.map((id) => id.toLowerCase()))];
  if (userIds.length > MAX_VISIBILITY_USER_IDS)
    throw new BadRequestError(`userIds must contain at most ${MAX_VISIBILITY_USER_IDS} ids`);
  return { channelId, userIds };
};
