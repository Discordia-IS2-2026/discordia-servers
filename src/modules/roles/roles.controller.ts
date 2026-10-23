import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateRole } from './dtos/create-role.dto.js';
import { parseDefaultPermissions } from './dtos/default-permissions.dto.js';
import { parseUpdateRolePermissions } from './dtos/update-role-permissions.dto.js';
import { parseReorderRoles } from './dtos/reorder-roles.dto.js';
import type { RolesService } from './roles.service.js';
import { parseListRoleMembers } from './dtos/list-role-members.dto.js';
import { parseDefaultRole } from './dtos/default-role.dto.js';

export class RolesController {
  constructor(private readonly service: RolesService) {}

  async delete(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    roleId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') throw new MethodNotAllowedError(['DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(roleId)) throw new BadRequestError('roleId must be a UUID');
    await this.service.delete(serverId, roleId, getUserId(req.headers));
    res.writeHead(204);
    res.end();
  }

  async defaultRole(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PUT') throw new MethodNotAllowedError(['PUT']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseDefaultRole(await readJson(req));
    sendJson(res, 200, await this.service.setDefaultRole(serverId, userId, input));
  }

  async listMembers(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    roleId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    const query = new URL(req.url ?? '/', 'http://localhost').searchParams;
    const parsed = parseListRoleMembers(serverId, roleId, query);
    const userId = getUserId(req.headers);
    const result = await this.service.listMembers(
      parsed.serverId,
      parsed.roleId,
      userId,
      parsed.input,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, result);
  }

  async managementContext(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const context = await this.service.managementContext(serverId, userId);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, context);
  }

  async reorder(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PUT') throw new MethodNotAllowedError(['PUT']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseReorderRoles(await readJson(req));
    sendJson(res, 200, await this.service.reorder(serverId, userId, input));
  }

  async list(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    sendJson(res, 200, await this.service.list(serverId, userId));
  }

  /**
   * Permisos por defecto del servidor (`Server.defaultPermissions`): GET para
   * cualquier miembro, PUT para el owner o un ADMINISTRATOR (CA2: quitar
   * MENTION_ROLES revoca la mención a roles).
   */
  async defaultPermissions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET' && req.method !== 'PUT') {
      throw new MethodNotAllowedError(['GET', 'PUT']);
    }
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const result =
      req.method === 'GET'
        ? await this.service.getDefaultPermissions(serverId, userId)
        : await this.service.updateDefaultPermissions(
            serverId,
            userId,
            parseDefaultPermissions(await readJson(req)),
          );
    sendJson(res, 200, result);
  }

  async updatePermissions(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    roleId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PUT') throw new MethodNotAllowedError(['PUT']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(roleId)) throw new BadRequestError('roleId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseUpdateRolePermissions(await readJson(req));
    sendJson(res, 200, await this.service.updatePermissions(serverId, roleId, userId, input));
  }

  async memberRoles(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    membershipId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') throw new MethodNotAllowedError(['GET']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(membershipId)) throw new BadRequestError('membershipId must be a UUID');
    const userId = getUserId(req.headers);
    const context = await this.service.memberRoles(serverId, membershipId, userId);
    res.setHeader('Cache-Control', 'private, no-store');
    sendJson(res, 200, context);
  }

  async membershipRole(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    membershipId: string | undefined,
    roleId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'PUT' && req.method !== 'DELETE')
      throw new MethodNotAllowedError(['PUT', 'DELETE']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(membershipId)) throw new BadRequestError('membershipId must be a UUID');
    if (!isUuid(roleId)) throw new BadRequestError('roleId must be a UUID');
    const userId = getUserId(req.headers);
    if (req.method === 'PUT') await this.service.assign(serverId, membershipId, roleId, userId);
    else await this.service.remove(serverId, membershipId, roleId, userId);
    res.writeHead(204);
    res.end();
  }

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') throw new MethodNotAllowedError(['GET', 'POST']);
    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseCreateRole(await readJson(req));
    sendJson(res, 201, await this.service.create(serverId, userId, input));
  }
}
