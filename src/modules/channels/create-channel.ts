import type { PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../http/errors.js';
import { isUuid } from '../../http/identity.js';

export interface CreateChannelInput {
  name: string;
  type: 'TEXT' | 'VOICE';
  categoryId: string | null;
  position?: number;
}

export const parseCreateChannel = (body: unknown): CreateChannelInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, 'body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  const allowed = new Set(['name', 'type', 'categoryId', 'position']);
  if (Object.keys(data).some((key) => !allowed.has(key))) {
    throw new HttpError(400, 'body contains unknown fields');
  }
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
    throw new HttpError(400, 'name must contain between 1 and 100 characters');
  }
  if (data.type !== 'TEXT' && data.type !== 'VOICE') {
    throw new HttpError(400, 'type must be TEXT or VOICE');
  }
  if (
    data.position !== undefined &&
    (typeof data.position !== 'number' ||
      !Number.isInteger(data.position) ||
      data.position < 0 ||
      data.position > 2147483647)
  ) {
    throw new HttpError(400, 'position must be an integer between 0 and 2147483647');
  }
  if (data.categoryId !== undefined && data.categoryId !== null && !isUuid(data.categoryId)) {
    throw new HttpError(400, 'categoryId must be a UUID or null');
  }
  return {
    name: data.name.trim(),
    type: data.type,
    position: data.position,
    categoryId: data.categoryId ?? null,
  };
};

export const createChannel = async (
  db: PrismaClient,
  serverId: string,
  userId: string,
  input: CreateChannelInput,
) =>
  db.$transaction(async (tx) => {
    // Serialize channel insertion per server, including when the group is empty.
    // The parameter is bound by Prisma, never interpolated into SQL text.
    await tx.$queryRaw`SELECT "id" FROM "Server" WHERE "id" = ${serverId} FOR UPDATE`;
    const server = await tx.server.findUnique({ where: { id: serverId } });
    if (!server) throw new HttpError(404, 'server not found');
    if (server.ownerId !== userId) {
      throw new HttpError(403, 'only the server owner can create channels');
    }
    if (input.categoryId !== null) {
      const category = await tx.category.findUnique({ where: { id: input.categoryId } });
      if (!category || category.serverId !== serverId) {
        throw new HttpError(400, 'category must belong to this server');
      }
    }

    const group = { serverId, categoryId: input.categoryId };
    // Check under the server lock, before shifting any positions.
    const duplicate = await tx.channel.findFirst({
      where: { ...group, name: { equals: input.name } },
      select: { id: true },
    });
    if (duplicate) {
      throw new HttpError(409, 'a channel with this name already exists in this category');
    }

    const { _max } = await tx.channel.aggregate({ where: group, _max: { position: true } });
    const endPosition = (_max.position ?? -1) + 1;
    if (endPosition > 2147483647) throw new HttpError(409, 'channel positions are exhausted');
    const position = input.position ?? endPosition;
    if (position > endPosition) {
      throw new HttpError(400, `position must be between 0 and ${endPosition}`);
    }
    if (position < endPosition) {
      await tx.channel.updateMany({
        where: { ...group, position: { gte: position } },
        data: { position: { increment: 1 } },
      });
    }
    return tx.channel.create({ data: { serverId, ...input, position } });
  });
