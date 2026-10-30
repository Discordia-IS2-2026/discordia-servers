import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgresql://test:test@localhost:5432/test';
process.env.RABBITMQ_URL ??= 'amqp://localhost';
const { parseMediaPublicBaseUrl } = await import('../../src/config/index.js');

test('MEDIA_PUBLIC_BASE_URL is normalized without a trailing slash', () => {
  assert.equal(
    parseMediaPublicBaseUrl('http://localhost:9000/discordia-media'),
    'http://localhost:9000/discordia-media',
  );
  assert.equal(
    parseMediaPublicBaseUrl('https://Discordia-API.duckdns.org:443/discordia-media/'),
    'https://discordia-api.duckdns.org/discordia-media',
  );
});

test('MEDIA_PUBLIC_BASE_URL must be a plain http(s) URL', () => {
  for (const raw of [
    'not a url',
    'localhost:9000/discordia-media',
    'ftp://storage/discordia-media',
    'https://user:pass@storage/discordia-media',
    'https://storage/discordia-media?x=1',
    'https://storage/discordia-media#x',
  ])
    assert.throws(() => parseMediaPublicBaseUrl(raw), /Invalid value for MEDIA_PUBLIC_BASE_URL/);
});
