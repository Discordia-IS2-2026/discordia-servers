import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { PrismaClient } from '../generated/prisma/client.js';
import { BadRequestError, ForbiddenError, UnauthorizedError } from '../http/errors.js';
import { isUuid } from '../http/identity.js';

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

export function accessIdentity(token: string, secret: string) {
  try {
    const identity = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (
      typeof identity === 'string' ||
      identity.type !== 'access' ||
      !isUuid(identity.sub) ||
      !Number.isSafeInteger(identity.exp) ||
      !Number.isSafeInteger(identity.iat)
    )
      throw new Error('invalid identity');
    return { userId: identity.sub, expiresAt: identity.exp!, issuedAt: identity.iat! };
  } catch {
    throw new UnauthorizedError('a valid access token is required');
  }
}

export async function hasServerAccess(
  db: PrismaClient,
  serverId: string,
  userId: string,
): Promise<boolean> {
  const server = await db.server.findUnique({ where: { id: serverId } });
  return Boolean(
    server &&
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
