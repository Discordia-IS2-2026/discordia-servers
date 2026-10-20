import { ForbiddenError } from '../../http/errors.js';

export type ServerStatus = 'active' | 'suspended';

export const SERVER_SUSPENDED_DETAIL = 'server is suspended';

/** Cualquier fila (o select parcial) de Server que traiga su estado vigente. */
export interface SuspendableServer {
  suspendedAt?: Date | null;
}

// Boolean() y no `!== null`: un select sin suspendedAt (undefined) cuenta como activo.
export const isServerSuspended = (server: SuspendableServer): boolean =>
  Boolean(server.suspendedAt);

export const serverStatus = (server: SuspendableServer): ServerStatus =>
  isServerSuspended(server) ? 'suspended' : 'active';

/**
 * Mientras dura la suspensión nadie opera sobre el servidor: ni miembros ni owner,
 * ni lecturas ni escrituras. Se llama después de los chequeos de existencia y de
 * permisos, para que alguien ajeno al servidor siga recibiendo su error habitual.
 */
export const assertServerNotSuspended = (server: SuspendableServer): void => {
  if (isServerSuspended(server)) throw new ForbiddenError(SERVER_SUSPENDED_DETAIL);
};
