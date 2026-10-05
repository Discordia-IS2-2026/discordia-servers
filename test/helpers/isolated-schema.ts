import { randomUUID } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type test from 'node:test';
import { PrismaPg } from '@prisma/adapter-pg';
import { Client } from 'pg';
import { config } from '../../src/config/index.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';

// Isolated schema: the relay must never publish or mark existing application events.
export const createIsolatedPrisma = async (t: test.TestContext): Promise<PrismaClient> => {
  const schema = `outbox_test_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: config.database.url });
  await admin.connect();
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const prisma = new PrismaClient({
    adapter: new PrismaPg(
      {
        connectionString: config.database.url,
        options: `-c search_path=${schema}`,
      },
      { schema },
    ),
  });
  t.after(async () => {
    await prisma.$disconnect();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  });
  await admin.query(`SET search_path TO "${schema}"`);
  const migrations = new URL('../../prisma/migrations/', import.meta.url);
  for (const entry of (await readdir(migrations, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (entry.isDirectory())
      await admin.query(await readFile(new URL(`${entry.name}/migration.sql`, migrations), 'utf8'));
  }
  return prisma;
};
