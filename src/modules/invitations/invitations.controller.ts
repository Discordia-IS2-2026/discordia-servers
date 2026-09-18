import type { IncomingMessage, ServerResponse } from 'node:http';
import { BadRequestError, MethodNotAllowedError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { parseCreateInvitation } from './dtos/create-invitation.dto.js';
import { parseInvitationCode } from './dtos/invitation-code.dto.js';
import type { InvitationsService } from './invitations.service.js';

export class InvitationsController {
  constructor(private readonly service: InvitationsService) {}

  async preview(
    req: IncomingMessage,
    res: ServerResponse,
    invitationCode: string | undefined,
  ): Promise<void> {
    if (req.method !== 'GET') {
      throw new MethodNotAllowedError(['GET']);
    }

    getUserId(req.headers);
    const code = parseInvitationCode(invitationCode);
    sendJson(res, 200, await this.service.preview(code));
  }

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['POST']);
    }

    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    const userId = getUserId(req.headers);
    const input = parseCreateInvitation(await readJson(req));
    sendJson(res, 201, await this.service.create(serverId, userId, input));
  }

  async revoke(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    invitationId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') {
      throw new MethodNotAllowedError(['DELETE']);
    }

    if (!isUuid(serverId)) throw new BadRequestError('serverId must be a UUID');
    if (!isUuid(invitationId)) throw new BadRequestError('invitationId must be a UUID');
    const userId = getUserId(req.headers);
    sendJson(res, 200, await this.service.revoke(serverId, invitationId, userId));
  }

  async join(
    req: IncomingMessage,
    res: ServerResponse,
    invitationCode: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') {
      throw new MethodNotAllowedError(['POST']);
    }

    const userId = getUserId(req.headers);
    const code = parseInvitationCode(invitationCode);
    sendJson(res, 200, await this.service.join(code, userId));
  }
}
