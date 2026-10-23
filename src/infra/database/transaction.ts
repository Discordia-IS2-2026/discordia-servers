import { setTimeout } from 'node:timers/promises';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';

const MAX_ATTEMPTS = 8;

const isWriteConflict = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === 'P2034') return true;
  // Raw SQL wraps PostgreSQL serialization/deadlock failures as P2010, not P2034.
  if (
    'code' in error &&
    error.code === 'P2010' &&
    'meta' in error &&
    typeof error.meta === 'object' &&
    error.meta !== null
  ) {
    const meta = error.meta;
    if ('code' in meta && (meta.code === '40001' || meta.code === '40P01')) return true;
    if ('driverAdapterError' in meta) return isWriteConflict(meta.driverAdapterError);
  }
  // The pg adapter can expose a commit conflict before Prisma wraps it as P2034.
  if (!('name' in error) || error.name !== 'DriverAdapterError' || !('cause' in error))
    return false;
  const cause = error.cause;
  return (
    typeof cause === 'object' &&
    cause !== null &&
    'kind' in cause &&
    cause.kind === 'TransactionWriteConflict'
  );
};

// Callbacks can run again: keep writes in the transaction and external effects in the outbox.
export async function serializableTransaction<T>(
  db: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.$transaction(work, { isolationLevel: 'Serializable' });
    } catch (error) {
      if (attempt >= MAX_ATTEMPTS || !isWriteConflict(error)) throw error;
      await setTimeout(10 * 2 ** (attempt - 1) + Math.random() * 20);
    }
  }
}
