import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface CreateOwnershipTransferDto {
  recipientId: string;
}

export const parseCreateOwnershipTransfer = (body: unknown): CreateOwnershipTransferDto => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }

  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'recipientId')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (!isUuid(data.recipientId)) {
    throw new BadRequestError('recipientId must be a UUID');
  }

  return { recipientId: data.recipientId };
};
