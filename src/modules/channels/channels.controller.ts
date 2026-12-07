import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { ChannelsService } from './channels.service.js';
import { parseCheckMembership } from './dtos/check-membership.dto.js';
import { parseChannelVisibility } from './dtos/channel-visibility.dto.js';
import { parseUserVisibleChannels } from './dtos/user-visible-channels.dto.js';
import { parseChannelRolePermissions } from './dtos/channel-role-permissions.dto.js';
import { parseCreateChannel } from './dtos/create-channel.dto.js';
import { parseUpdateChannel } from './dtos/update-channel.dto.js';
import { parseCreateThread } from './dtos/thread.dto.js';
import { parseUpdateThread } from './dtos/update-thread.dto.js';
import { parseBatchChannelPermissions } from './dtos/batch-channel-permissions.dto.js';

export class ChannelsController {
  constructor(private readonly service: ChannelsService) {}

  async batchRolePermissions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PUT') throw new MethodNotAllowedError(['PUT']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseBatchChannelPermissions(await readJson(req));
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.batchRolePermissions(serverId, channelId, userId, input));
  }

  async listRolePermissions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(
      res,
      200,
      await this.service.listRolePermissions(serverId, channelId, getUserId(req.headers)),
    );
  }

  async rolePermissions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
    roleId: string | undefined,
  ): Promise<void> {
    if (!['GET', 'PUT', 'DELETE'].includes(req.method ?? ''))
      throw new MethodNotAllowedError(['GET', 'PUT', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    if (!isUuid(roleId)) throw new BadRequestError('roleId must be a UUID');
    const userId = getUserId(req.headers);
    if (req.method === 'GET')
      sendJson(
        res,
        200,
        await this.service.getRolePermissions(serverId, channelId, roleId, userId),
      );
    else if (req.method === 'PUT') {
      const input = parseChannelRolePermissions(await readJson(req));
      sendJson(
        res,
        200,
        await this.service.putRolePermissions(serverId, channelId, roleId, userId, input),
      );
    } else {
      await this.service.deleteRolePermissions(serverId, channelId, roleId, userId);
      res.writeHead(204);
      res.end();
    }
  }

  async checkMembership(
    req: IncomingMessage,
    res: ServerResponse,
    channelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const input = parseCheckMembership(channelId, query);
    const result = await this.service.checkMembership(input);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }

  async channelVisibility(
    req: IncomingMessage,
    res: ServerResponse,
    channelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['POST']);
    const input = parseChannelVisibility(channelId, await readJson(req));
    const result = await this.service.channelVisibility(input);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }

  async userVisibleChannels(
    req: IncomingMessage,
    res: ServerResponse,
    userId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['POST']);
    const input = parseUserVisibleChannels(userId, await readJson(req));
    const result = await this.service.userVisibleChannels(input);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }

  async list(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') {
      throw new MethodNotAllowedError(['GET', 'POST']);
    }

    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const result = await this.service.list(serverId, getUserId(req.headers));
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }

  async delete(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') {
      throw new MethodNotAllowedError(['PATCH', 'DELETE']);
    }

    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    const userId = getUserId(req.headers);
    const body: unknown = await readJson(req);
    if (
      typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).length !== 1 ||
      !('confirm' in body) ||
      body.confirm !== true
    ) {
      throw new BadRequestError('explicit confirmation required: send { "confirm": true }');
    }
    await this.service.delete(serverId, channelId, userId);
    res.writeHead(204);
    res.end();
  }

  async update(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    channelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PATCH') {
      throw new MethodNotAllowedError(['PATCH', 'DELETE']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseUpdateChannel(await readJson(req));
    const channel = await this.service.update(serverId, channelId, userId, input);
    sendJson(res, 200, channel);
  }

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['GET', 'POST']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseCreateChannel(await readJson(req));
    const channel = await this.service.create(serverId, userId, input);
    sendJson(res, 201, channel);
  }

  async listThreads(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    parentChannelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(parentChannelId)) throw new BadRequestError('channelId must be a UUID');
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    if ([...query.keys()].some((key) => key !== 'includeArchived'))
      throw new BadRequestError('query contains unknown fields');
    const includeArchived = query.get('includeArchived');
    if (includeArchived !== null && includeArchived !== 'true' && includeArchived !== 'false')
      throw new BadRequestError('includeArchived must be true or false');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(
      res,
      200,
      await this.service.listThreads(
        serverId,
        parentChannelId,
        getUserId(req.headers),
        includeArchived === 'true',
      ),
    );
  }

  async createThread(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    parentChannelId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(parentChannelId)) throw new BadRequestError('channelId must be a UUID');
    const input = parseCreateThread(await readJson(req));
    const thread = await this.service.createThread(
      serverId,
      parentChannelId,
      getUserId(req.headers),
      input,
    );
    sendJson(res, 201, thread);
  }

  async getThread(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    threadId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET', 'PATCH', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(threadId)) throw new BadRequestError('threadId must be a UUID');
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, await this.service.getThread(serverId, threadId, getUserId(req.headers)));
  }

  async updateThread(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    threadId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PATCH') throw new MethodNotAllowedError(['GET', 'PATCH', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(threadId)) throw new BadRequestError('threadId must be a UUID');
    const input = parseUpdateThread(await readJson(req));
    sendJson(
      res,
      200,
      await this.service.updateThread(serverId, threadId, getUserId(req.headers), input),
    );
  }

  async deleteThread(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    threadId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['GET', 'PATCH', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(threadId)) throw new BadRequestError('threadId must be a UUID');
    await this.service.deleteThread(serverId, threadId, getUserId(req.headers));
    res.writeHead(204);
    res.end();
  }
}
