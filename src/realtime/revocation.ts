import { createClient } from 'redis';
import { loggerFor } from '../logging/logger.js';
import type { RevocationCheck } from './protocol.js';

interface RevocationChecker {
  connect(): Promise<void>;
  close(): Promise<void>;
  isRevoked: RevocationCheck;
  /** Mismo criterio que discordia-users (is_session_revoked): iat <= marca. */
  isSessionRevoked: RevocationCheck;
}

export function createRevocationChecker(url: string): RevocationChecker {
  const redis = createClient({ url, disableOfflineQueue: true });
  redis.on('error', () =>
    loggerFor('realtime-revocation').warn('Redis unavailable; broker authorization denied'),
  );
  return {
    connect: async () => {
      await redis.connect();
    },
    close: async () => {
      await redis.quit();
    },
    isRevoked: async (userId: string, issuedAt: number) => {
      const revokedAt = await redis.get(`password_revoked:${userId}`);
      return revokedAt !== null && issuedAt < Number(revokedAt);
    },
    isSessionRevoked: async (userId: string, issuedAt: number) => {
      const revokedAt = await redis.get(`password_revoked:${userId}`);
      // <= a propósito, como users: un token del mismo segundo que la suspensión no sobrevive.
      return revokedAt !== null && issuedAt <= Number(revokedAt);
    },
  };
}
