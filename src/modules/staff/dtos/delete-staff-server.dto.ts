import { BadRequestError } from '../../../http/errors.js';
import { SERVER_NAME_MAX_LENGTH } from '../../servers/servers.constants.js';

export const MAX_DELETION_REASON_LENGTH = 512;

export interface DeleteStaffServerDto {
  reason: string;
  confirmationName: string;
}

const ALLOWED_FIELDS = new Set(['reason', 'confirmationName']);

/**
 * El motivo es obligatorio (queda en la auditoría) y, como en el borrado del
 * owner, hay que escribir el nombre exacto: un id equivocado no borra otro servidor.
 */
export const parseDeleteStaffServer = (body: unknown): DeleteStaffServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => !ALLOWED_FIELDS.has(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (typeof data.reason !== 'string') throw new BadRequestError('reason is required');
  const reason = data.reason.trim();
  if (reason === '') throw new BadRequestError('reason must not be empty');
  if (reason.length > MAX_DELETION_REASON_LENGTH) {
    throw new BadRequestError(`reason must be at most ${MAX_DELETION_REASON_LENGTH} characters`);
  }

  // Sin normalizar, igual que DELETE /servers/:id: distingue mayúsculas y espacios.
  const { confirmationName } = data;
  if (
    typeof confirmationName !== 'string' ||
    !confirmationName.length ||
    confirmationName.length > SERVER_NAME_MAX_LENGTH
  ) {
    throw new BadRequestError('confirmationName must contain the exact server name');
  }

  return { reason, confirmationName };
};
