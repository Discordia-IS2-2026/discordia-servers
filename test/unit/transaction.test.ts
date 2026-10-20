import assert from 'node:assert/strict';
import test from 'node:test';
import type { Prisma, PrismaClient } from '../../src/generated/prisma/client.js';
import { serializableTransaction } from '../../src/infra/database/transaction.js';

test('serialization conflicts rerun the whole callback in a fresh serializable transaction', async () => {
  let attempts = 0;
  const transactions: Prisma.TransactionClient[] = [];
  const db = {
    $transaction: async (
      work: (tx: Prisma.TransactionClient) => Promise<number>,
      options: { isolationLevel: string },
    ) => {
      assert.equal(options.isolationLevel, 'Serializable');
      attempts++;
      const result = await work({} as Prisma.TransactionClient);
      // A conflict may be detected at commit, after the callback has finished.
      if (attempts < 3) throw Object.assign(new Error('write conflict'), { code: 'P2034' });
      return result;
    },
  } as unknown as PrismaClient;
  const result = await serializableTransaction(db, async (tx) => {
    transactions.push(tx);
    return attempts;
  });
  assert.equal(result, 3);
  assert.equal(new Set(transactions).size, 3);
});

test('persistent transaction conflicts stop after eight attempts and retain the original error', async () => {
  let attempts = 0;
  const error = Object.assign(new Error('write conflict'), { code: 'P2034' });
  const db = {
    $transaction: async () => {
      attempts++;
      throw error;
    },
  } as unknown as PrismaClient;
  await assert.rejects(
    serializableTransaction(db, async () => undefined),
    (received) => received === error,
  );
  assert.equal(attempts, 8);
});

test('pg adapter serialization and deadlock errors at commit are retried', async () => {
  for (const originalCode of ['40001', '40P01']) {
    let attempts = 0;
    const error = Object.assign(new Error('TransactionWriteConflict'), {
      name: 'DriverAdapterError',
      cause: { kind: 'TransactionWriteConflict', originalCode },
    });
    const db = {
      $transaction: async () => {
        if (++attempts === 1) throw error;
        return 'committed';
      },
    } as unknown as PrismaClient;
    assert.equal(await serializableTransaction(db, async () => 'committed'), 'committed');
    assert.equal(attempts, 2);
  }
});

test('raw SQL serialization/deadlock P2010 wrappers retry only transaction conflicts', async () => {
  for (const meta of [
    { code: '40001' },
    { code: '40P01' },
    {
      driverAdapterError: {
        name: 'DriverAdapterError',
        cause: { kind: 'TransactionWriteConflict', originalCode: '40001' },
      },
    },
  ]) {
    let attempts = 0;
    const db = {
      $transaction: async () => {
        if (++attempts === 1) throw { code: 'P2010', meta };
        return 'committed';
      },
    } as unknown as PrismaClient;
    assert.equal(await serializableTransaction(db, async () => 'committed'), 'committed');
    assert.equal(attempts, 2);
  }
});

test('validation, uniqueness and unexpected errors are never retried', async () => {
  for (const error of [
    Object.assign(new Error('duplicate'), { code: 'P2002' }),
    Object.assign(new Error('forbidden'), { status: 403 }),
    new Error('connection lost'),
    null,
    { name: 'DriverAdapterError', cause: { kind: 'UniqueConstraintViolation' } },
    { name: 'DriverAdapterError', cause: null },
    { code: 'P2010', meta: { code: '23505' } },
    {
      code: 'P2010',
      meta: {
        driverAdapterError: {
          name: 'DriverAdapterError',
          cause: { kind: 'UniqueConstraintViolation' },
        },
      },
    },
    { code: 'P2010', meta: null },
  ]) {
    let attempts = 0;
    const db = {
      $transaction: async () => {
        attempts++;
        throw error;
      },
    } as unknown as PrismaClient;
    await assert.rejects(
      serializableTransaction(db, async () => undefined),
      (received) => received === error,
    );
    assert.equal(attempts, 1);
  }
});
