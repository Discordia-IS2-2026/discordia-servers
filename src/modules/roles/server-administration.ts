import { ForbiddenError, NotFoundError } from '../../http/errors.js';
import { assertServerNotSuspended, type SuspendableServer } from '../servers/server-suspension.js';
import { hasAdministratorRole } from './effective-permissions.js';

export interface AdministrableServer extends SuspendableServer {
  ownerId: string;
}

export interface ServerAdministrationReader<TServer extends AdministrableServer> {
  findServer(serverId: string): PromiseLike<TServer | null>;
  findMembershipWithRoles(
    serverId: string,
    userId: string,
  ): PromiseLike<{ roles: readonly { role: { permissions: readonly string[] } }[] } | null>;
}

/**
 * Structural server administration (channels, server settings) is deliberately
 * narrower than role management: only the owner or a real member with
 * ADMINISTRATOR may do it. Defaults and channel overrides never confer this
 * authority. Non-members get the same 403 as members without the role.
 */
export const requireServerAdministration = async <TServer extends AdministrableServer>(
  reader: ServerAdministrationReader<TServer>,
  serverId: string,
  userId: string,
  forbiddenDetail: string,
): Promise<TServer> => {
  const server = await reader.findServer(serverId);
  if (!server) throw new NotFoundError('server not found');
  if (server.ownerId !== userId) {
    const membership = await reader.findMembershipWithRoles(serverId, userId);
    if (!membership || !hasAdministratorRole(membership.roles.map(({ role }) => role)))
      throw new ForbiddenError(forbiddenDetail);
  }
  assertServerNotSuspended(server);
  return server;
};
