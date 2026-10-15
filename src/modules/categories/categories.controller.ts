import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import type { CategoriesService } from './categories.service.js';
import { parseCreateCategory } from './dtos/create-category.dto.js';
import { parseUpdateCategory } from './dtos/update-category.dto.js';

export class CategoriesController {
  constructor(private readonly service: CategoriesService) {}

  async update(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    categoryId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PATCH') throw new MethodNotAllowedError(['PATCH']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(categoryId)) throw new BadRequestError('categoryId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseUpdateCategory(await readJson(req));
    sendJson(res, 200, await this.service.update(serverId, categoryId, userId, input));
  }

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseCreateCategory(await readJson(req));
    sendJson(res, 201, await this.service.create(serverId, userId, input));
  }

  async list(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const result = await this.service.list(serverId, getUserId(req.headers));
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }
}
