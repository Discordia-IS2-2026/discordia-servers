import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

/** Tope de ids por consulta: acota el `IN` de la query y el fan-out de notificaciones. */
export const MAX_MENTION_IDS = 100;

export interface ResolveMentionsInput {
  serverId: string;
  userIds: string[];
}

export interface ResolveMentionsResponseDto {
  /** Intersección con los miembros reales del servidor, en el orden pedido. */
  userIds: string[];
}

export const parseResolveMentions = (
  serverId: string | undefined,
  query: URLSearchParams,
): ResolveMentionsInput => {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  if ([...query.keys()].some((key) => key !== 'userIds')) {
    throw new BadRequestError('query contains unknown fields');
  }

  const values = query.getAll('userIds');
  if (values.length !== 1) {
    throw new BadRequestError('userIds must be a single comma-separated query parameter');
  }

  const [value] = values;
  if (value === undefined) {
    throw new BadRequestError('userIds must be a single comma-separated query parameter');
  }

  const raw = value.split(',').map((id) => id.trim());
  if (raw.some((id) => id.length === 0)) {
    throw new BadRequestError('userIds must be a comma-separated list of UUIDs');
  }

  const userIds = [...new Set(raw)];
  if (userIds.length > MAX_MENTION_IDS) {
    throw new BadRequestError(`userIds must contain at most ${MAX_MENTION_IDS} ids`);
  }
  if (!userIds.every(isUuid)) {
    throw new BadRequestError('every userIds entry must be a UUID');
  }

  return { serverId, userIds };
};
