import { BadRequestError } from '../../../http/errors.js';
import { SERVER_NAME_MAX_LENGTH } from '../servers.constants.js';

export const parseDeleteServer = (body: unknown): string => {
  if (
    typeof body !== 'object' ||
    body === null ||
    Array.isArray(body) ||
    Object.keys(body).length !== 1 ||
    !('confirmationName' in body) ||
    typeof body.confirmationName !== 'string' ||
    !body.confirmationName.length ||
    body.confirmationName.length > SERVER_NAME_MAX_LENGTH
  ) {
    throw new BadRequestError('confirmationName must contain the exact server name');
  }
  return body.confirmationName;
};
