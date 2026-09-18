import { NotFoundError } from '../../../http/errors.js';

const INVITATION_CODE_PATTERN = /^[A-Za-z0-9_-]{32}$/;

export const parseInvitationCode = (code: string | undefined): string => {
  if (code === undefined || !INVITATION_CODE_PATTERN.test(code)) {
    throw new NotFoundError('invitation is invalid or unavailable');
  }

  return code;
};
