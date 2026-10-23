import jwt from 'jsonwebtoken';

export const TEST_JWT_SECRET = 'test-staff-secret';

/** Access token como los que emite discordia-users (sub, rol, type, iat, exp). */
export const signAccessToken = (
  userId: string,
  rol: string | null = 'staff',
  options: { type?: string; secret?: string; iat?: number } = {},
): string =>
  jwt.sign(
    {
      sub: userId,
      ...(rol === null ? {} : { rol }),
      type: options.type ?? 'access',
      ...(options.iat === undefined ? {} : { iat: options.iat }),
    },
    options.secret ?? TEST_JWT_SECRET,
    { expiresIn: 3600 },
  );

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
