import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

/**
 * Tope de ids por parámetro. `userIds` y `roleIds` se acotan por separado: el
 * request acota el `IN` de la query, pero la expansión de roles puede devolver
 * muchos más usuarios (ver `MAX_RESOLVED_MENTION_USERS`).
 */
export const MAX_MENTION_IDS = 100;

/**
 * Tope del conjunto expandido que devuelve el endpoint (usuarios explícitos +
 * miembros de los roles aceptados). Acota el tamaño del mensaje y el fan-out de
 * notificaciones de un solo request; un rol más grande que este tope se trunca.
 */
export const MAX_RESOLVED_MENTION_USERS = 1000;

export interface ResolveMentionsInput {
  serverId: string;
  /** Ids de `<@userId>` del mensaje (deduplicados, en orden de aparición). */
  userIds: string[];
  /** Ids de `<@&roleId>` del mensaje (deduplicados, en orden de aparición). */
  roleIds: string[];
}

export interface ResolveMentionsResponseDto {
  /** Usuarios a notificar: pedidos que son miembros + miembros de roles aceptados. */
  userIds: string[];
  /** Roles aceptados: existen en el servidor y el actor puede mencionarlos. */
  roleIds: string[];
}

const parseIdList = (name: 'userIds' | 'roleIds', query: URLSearchParams): string[] => {
  const values = query.getAll(name);
  if (values.length === 0) return [];
  if (values.length !== 1) {
    throw new BadRequestError(`${name} must be a single comma-separated query parameter`);
  }

  const [value] = values;
  if (value === undefined || value.length === 0) {
    throw new BadRequestError(`${name} must be a comma-separated list of UUIDs`);
  }

  const raw = value.split(',').map((id) => id.trim().toLowerCase());
  if (raw.some((id) => id.length === 0)) {
    throw new BadRequestError(`${name} must be a comma-separated list of UUIDs`);
  }

  const ids = [...new Set(raw)];
  if (ids.length > MAX_MENTION_IDS) {
    throw new BadRequestError(`${name} must contain at most ${MAX_MENTION_IDS} ids`);
  }
  if (!ids.every(isUuid)) {
    throw new BadRequestError(`every ${name} entry must be a UUID`);
  }

  return ids;
};

/**
 * `userIds` y `roleIds` son opcionales pero al menos uno debe venir; cada uno es
 * una única lista separada por comas de UUID, sin entradas vacías, deduplicada y
 * con tope `MAX_MENTION_IDS`. No se admiten parámetros adicionales: `@everyone`
 * (CA3) todavía no tiene representación acá.
 */
export const parseResolveMentions = (
  serverId: string | undefined,
  query: URLSearchParams,
): ResolveMentionsInput => {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  if ([...query.keys()].some((key) => key !== 'userIds' && key !== 'roleIds')) {
    throw new BadRequestError('query contains unknown fields');
  }

  const userIds = parseIdList('userIds', query);
  const roleIds = parseIdList('roleIds', query);
  if (userIds.length === 0 && roleIds.length === 0) {
    throw new BadRequestError('userIds or roleIds is required');
  }

  return { serverId, userIds, roleIds };
};
