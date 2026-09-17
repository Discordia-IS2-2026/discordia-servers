import { randomBytes } from 'node:crypto';

export interface InvitationCodeGenerator {
  generate(): string;
}

export class CryptoInvitationCodeGenerator implements InvitationCodeGenerator {
  generate(): string {
    return randomBytes(24).toString('base64url');
  }
}
