import type { Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { Server } from 'socket.io';
import type { PrismaClient } from '../generated/prisma/client.js';

export const ORDER_EVENT = 'server.order.updated';
export const SERVER_SOCKET_PATH = '/servers/socket.io';
export const serverRoom = (serverId: string) => `server:${serverId}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function createServerOrderSocket(
  http: HttpServer,
  db: PrismaClient,
  secret: string,
): Server {
  if (!secret) throw new Error('JWT_SECRET is required for server realtime');
  const io = new Server(http, { path: SERVER_SOCKET_PATH, transports: ['websocket'] });
  io.use(async (socket, next) => {
    try {
      const token: unknown = socket.handshake.auth?.token;
      if (typeof token !== 'string') throw new Error('missing access token');
      const identity = jwt.verify(token, secret);
      if (
        typeof identity === 'string' ||
        identity.type !== 'access' ||
        typeof identity.sub !== 'string' ||
        !UUID.test(identity.sub)
      ) {
        throw new Error('invalid access token');
      }
      const serverId = socket.handshake.query.serverId;
      if (typeof serverId !== 'string' || !UUID.test(serverId)) throw new Error('invalid serverId');
      const server = await db.server.findUnique({ where: { id: serverId } });
      if (
        !server ||
        (server.ownerId !== identity.sub &&
          !(await db.membership.findUnique({
            where: { serverId_userId: { serverId, userId: identity.sub } },
          })))
      )
        throw new Error('server membership denied');
      socket.data.serverId = serverId;
      socket.data.userId = identity.sub;
      next();
    } catch {
      next(new Error('server subscription denied'));
    }
  });
  io.on('connection', (socket) => {
    void socket.join(serverRoom(socket.data.serverId as string));
  });
  return io;
}
