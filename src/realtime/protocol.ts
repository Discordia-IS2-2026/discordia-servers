import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../generated/prisma/client.js';
import { accessIdentity } from '../http/access-token.js';
import { BadRequestError, ForbiddenError, UnauthorizedError } from '../http/errors.js';
import { isUuid } from '../http/identity.js';
import { isServerSuspended } from '../modules/servers/server-suspension.js';

export { accessIdentity };

export const REALTIME_EXCHANGE = 'discordia.realtime';
export const orderRoutingKey = (serverId: string) => `server.${serverId}.order.updated`;
export type RevocationCheck = (userId: string, issuedAt: number) => Promise<boolean>;
export interface SubscriptionIdentity {
  serverId: string;
  userId: string;
  expiresAt: number;
  issuedAt: number;
  nonce: string;
}
export const subscriptionLogin = (identity: SubscriptionIdentity) =>
  `realtime.${identity.serverId}.${identity.userId}.${identity.expiresAt}.${identity.issuedAt}.${identity.nonce}`;

export function parseSubscriptionLogin(login: string): SubscriptionIdentity | undefined {
  const [prefix, serverId, userId, expires, issued, nonce, extra] = login.split('.');
  if (
    prefix !== 'realtime' ||
    extra !== undefined ||
    !isUuid(serverId) ||
    !isUuid(userId) ||
    !isUuid(nonce) ||
    !/^\d+$/.test(expires ?? '') ||
    !/^\d+$/.test(issued ?? '')
  )
    return;
  const expiresAt = Number(expires);
  const issuedAt = Number(issued);
  if (!Number.isSafeInteger(expiresAt) || !Number.isSafeInteger(issuedAt) || issuedAt >= expiresAt)
    return;
  return { serverId, userId, expiresAt, issuedAt, nonce };
}

export async function hasServerAccess(
  db: PrismaClient,
  serverId: string,
  userId: string,
): Promise<boolean> {
  const server = await db.server.findUnique({ where: { id: serverId } });
  // Suspendido: ni credenciales nuevas ni autorización del broker, aunque sea miembro.
  return Boolean(
    server &&
    !isServerSuspended(server) &&
    (server.ownerId === userId ||
      (await db.membership.findUnique({
        where: { serverId_userId: { serverId, userId } },
      }))),
  );
}

export async function issueSubscription(
  db: PrismaClient,
  secret: string,
  serverId: string,
  token: string,
  isRevoked: RevocationCheck = async () => false,
) {
  if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
  const identity = accessIdentity(token, secret);
  if (await isRevoked(identity.userId, identity.issuedAt))
    throw new UnauthorizedError('access token revoked');
  if (!(await hasServerAccess(db, serverId, identity.userId)))
    throw new ForbiddenError('server membership denied');
  const login = subscriptionLogin({ ...identity, serverId, nonce: randomUUID() });
  return {
    login,
    passcode: token,
    queue: login,
    destination: `/exchange/${REALTIME_EXCHANGE}/${orderRoutingKey(serverId)}`,
    host: '/',
    expiresAt: identity.expiresAt,
  };
}
