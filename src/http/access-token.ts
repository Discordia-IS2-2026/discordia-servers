import jwt from 'jsonwebtoken';
import { UnauthorizedError } from './errors.js';
import { isUuid } from './identity.js';

export interface AccessIdentity {
  userId: string;
  /** Claim `rol` del JWT ("user" | "staff"); null si no viene. */
  role: string | null;
  expiresAt: number;
  issuedAt: number;
}

/** Verifica un access token de discordia-users (HS256, type "access") y devuelve su identidad. */
export function accessIdentity(token: string, secret: string): AccessIdentity {
  try {
    const identity = jwt.verify(token, secret, { algorithms: ['HS256'] });
    if (
      typeof identity === 'string' ||
      identity.type !== 'access' ||
      !isUuid(identity.sub) ||
      !Number.isSafeInteger(identity.exp) ||
      !Number.isSafeInteger(identity.iat)
    )
      throw new Error('invalid identity');
    return {
      userId: identity.sub,
      role: typeof identity.rol === 'string' ? identity.rol : null,
      expiresAt: identity.exp!,
      issuedAt: identity.iat!,
    };
  } catch {
    throw new UnauthorizedError('a valid access token is required');
  }
}

export const bearerToken = (authorization: string | undefined): string =>
  authorization?.startsWith('Bearer ') ? authorization.slice(7) : '';
