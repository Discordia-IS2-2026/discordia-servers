import { createServer } from 'node:http';
import type { PrismaClient } from '../generated/prisma/client.js';
import { loggerFor } from '../logging/logger.js';
import {
  accessIdentity,
  hasServerAccess,
  orderRoutingKey,
  parseSubscriptionLogin,
  REALTIME_EXCHANGE,
  type RevocationCheck,
} from './protocol.js';

const logger = loggerFor('rabbit-authorization');

export async function authorizeSubscription(
  db: PrismaClient,
  secret: string,
  operation: string,
  params: URLSearchParams,
  isRevoked: RevocationCheck = async () => false,
): Promise<boolean> {
  const login = params.get('username') ?? '';
  const identity = parseSubscriptionLogin(login);
  if (!identity || identity.expiresAt <= Date.now() / 1000) return false;
  if (operation === 'user') {
    const token = accessIdentity(params.get('password') ?? '', secret);
    if (
      token.userId !== identity.userId ||
      token.expiresAt !== identity.expiresAt ||
      token.issuedAt !== identity.issuedAt
    )
      return false;
  } else if (params.get('vhost') !== '/') return false;
  if (
    (await isRevoked(identity.userId, identity.issuedAt)) ||
    !(await hasServerAccess(db, identity.serverId, identity.userId))
  )
    return false;
  if (operation === 'user' || operation === 'vhost') return true;
  const permission = params.get('permission');
  if (operation === 'resource') {
    if (params.get('resource') === 'queue')
      return (
        params.get('name') === login && ['configure', 'read', 'write'].includes(permission ?? '')
      );
    return (
      params.get('resource') === 'exchange' &&
      params.get('name') === REALTIME_EXCHANGE &&
      permission === 'read'
    );
  }
  return (
    operation === 'topic' &&
    params.get('name') === REALTIME_EXCHANGE &&
    permission === 'read' &&
    params.get('routing_key') === orderRoutingKey(identity.serverId)
  );
}

/** Private broker callback port; never mounted on the public REST gateway. */
export function createRabbitAuthorizationServer(
  db: PrismaClient,
  secret: string,
  isRevoked: RevocationCheck,
) {
  return createServer(async (req, res) => {
    let allowed = false;
    try {
      const operation = /^\/rabbit\/auth\/(user|vhost|resource|topic)$/.exec(req.url ?? '')?.[1];
      if (req.method === 'POST' && operation) {
        let body = '';
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          body += chunk.toString();
          if (body.length > 16_384) {
            req.resume();
            throw new Error('authorization body too large');
          }
        }
        allowed = await authorizeSubscription(
          db,
          secret,
          operation,
          new URLSearchParams(body),
          isRevoked,
        );
      }
    } catch {
      // Passwords/access tokens must never appear in broker callback logs.
      logger.debug('RabbitMQ authorization denied');
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end(allowed ? 'allow' : 'deny');
  });
}
