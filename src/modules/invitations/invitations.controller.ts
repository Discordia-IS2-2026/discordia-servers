import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpError } from '../../http/errors.js';
import { getUserId, isUuid } from '../../http/identity.js';
import { readJson, sendJson } from '../../http/json.js';
import { loggerFor } from '../../logging/logger.js';
import { parseCreateInvitation } from './dtos/create-invitation.dto.js';
import type { InvitationsService } from './invitations.service.js';

const logger = loggerFor('invitations');

const handleError = (res: ServerResponse, error: unknown, action: string): void => {
  if (error instanceof HttpError) {
    sendJson(res, error.status, { error: error.message });
  } else if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'P2003'
  ) {
    sendJson(res, 409, { error: 'server changed; retry the request' });
  } else {
    logger.error({ error }, `invitation ${action} failed`);
    sendJson(res, 500, { error: 'internal server error' });
  }
};

export class InvitationsController {
  constructor(private readonly service: InvitationsService) {}

  async create(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST');
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }

    try {
      if (!isUuid(serverId)) throw new HttpError(400, 'serverId must be a UUID');
      const userId = getUserId(req.headers);
      const input = parseCreateInvitation(await readJson(req));
      sendJson(res, 201, await this.service.create(serverId, userId, input));
    } catch (error) {
      handleError(res, error, 'creation');
    }
  }

  async revoke(
    req: IncomingMessage,
    res: ServerResponse,
    serverId: string | undefined,
    invitationId: string | undefined,
  ): Promise<void> {
    if (req.method !== 'DELETE') {
      res.setHeader('allow', 'DELETE');
      sendJson(res, 405, { error: 'method not allowed' });
      return;
    }

    try {
      if (!isUuid(serverId)) throw new HttpError(400, 'serverId must be a UUID');
      if (!isUuid(invitationId)) throw new HttpError(400, 'invitationId must be a UUID');
      const userId = getUserId(req.headers);
      sendJson(res, 200, await this.service.revoke(serverId, invitationId, userId));
    } catch (error) {
      handleError(res, error, 'revocation');
    }
  }
}
