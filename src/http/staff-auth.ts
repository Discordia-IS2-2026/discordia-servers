import type { IncomingHttpHeaders } from 'node:http';
import { accessIdentity, bearerToken } from './access-token.js';
import { ForbiddenError, UnauthorizedError } from './errors.js';

/** (userId, iat) → true si la sesión fue revocada después de emitir ese token. */
export type SessionRevocationCheck = (userId: string, issuedAt: number) => Promise<boolean>;

/** Devuelve el id del staff autenticado o lanza 401/403. */
export type StaffAuthenticator = (headers: IncomingHttpHeaders) => Promise<string>;

/**
 * El rol no se toma de un header (X-User-Role) que cualquiera que llegue directo
 * al puerto del servicio podría falsificar. Igual que discordia-users
 * (get_current_staff_id): se verifica el access token de Authorization, su
 * revocación en Redis y el claim `rol`. El Gateway exige el rol antes; esto es
 * la segunda barrera y la que vale si alguien saltea el Gateway.
 */
export const createStaffAuthenticator =
  (secret: string, isSessionRevoked: SessionRevocationCheck): StaffAuthenticator =>
  async (headers) => {
    const identity = accessIdentity(bearerToken(headers.authorization), secret);
    if (await isSessionRevoked(identity.userId, identity.issuedAt)) {
      throw new UnauthorizedError('access token revoked');
    }
    if (identity.role !== 'staff') throw new ForbiddenError('staff role required');
    return identity.userId;
  };
