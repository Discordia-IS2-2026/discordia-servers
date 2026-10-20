import { BadRequestError } from '../../../http/errors.js';

export const MAX_SUSPENSION_REASON_LENGTH = 512;

export interface SuspendServerDto {
  reason: string;
}

// El motivo es obligatorio: queda en el historial que consulta el staff.
export const parseSuspendServer = (body: unknown): SuspendServerDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'reason')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (typeof data.reason !== 'string') throw new BadRequestError('reason is required');

  const reason = data.reason.trim();
  if (reason === '') throw new BadRequestError('reason must not be empty');
  if (reason.length > MAX_SUSPENSION_REASON_LENGTH) {
    throw new BadRequestError(`reason must be at most ${MAX_SUSPENSION_REASON_LENGTH} characters`);
  }

  return { reason };
};
