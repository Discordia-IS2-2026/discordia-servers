import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

/**
 * Tope de ids por request, como el de channel-visibility: entra en el límite de
 * 16 KiB del body y acota los `IN`. El caller parte en lotes.
 */
export const MAX_VISIBLE_CHANNEL_IDS = 400;

export interface UserVisibleChannelsInput {
  userId: string;
  /** Deduplicados y en minúscula, en el orden pedido. */
  channelIds: string[];
}

export interface UserVisibleChannelsResponseDto {
  userId: string;
  /**
   * Los `channelIds` pedidos que el usuario puede ver (VIEW_CHANNEL), en el orden
   * pedido. Un hilo se ve si se ve su canal padre. Los que no existen no están.
   */
  visibleChannelIds: string[];
}

export const parseUserVisibleChannels = (
  userId: string | undefined,
  body: unknown,
): UserVisibleChannelsInput => {
  if (!isUuid(userId)) throw new BadRequestError('userId must be a UUID');
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new BadRequestError('body must be a JSON object');
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'channelIds'))
    throw new BadRequestError('body contains unknown fields');
  if (!Array.isArray(data.channelIds) || !data.channelIds.every(isUuid))
    throw new BadRequestError('channelIds must be an array of UUIDs');
  const channelIds = [...new Set(data.channelIds.map((id) => id.toLowerCase()))];
  if (channelIds.length > MAX_VISIBLE_CHANNEL_IDS)
    throw new BadRequestError(`channelIds must contain at most ${MAX_VISIBLE_CHANNEL_IDS} ids`);
  return { userId: userId.toLowerCase(), channelIds };
};
