import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestError } from '../../src/http/errors.js';
import {
  dedupeBlockedWords,
  foldBlockedWord,
  isValidBlockedWord,
  normalizeBlockedWord,
} from '../../src/modules/word-filter/blocked-words.js';
import { parseUpdateWordFilter } from '../../src/modules/word-filter/dtos/update-word-filter.dto.js';
import { RoleWordFilterPermissionChecker } from '../../src/modules/word-filter/word-filter-permission-checker.js';

test('normalizes to trimmed lowercase NFC and folds accents for comparison', () => {
  assert.equal(normalizeBlockedWord('  CAMIÓN '), 'camión');
  assert.equal(normalizeBlockedWord('Camión'), 'camión');
  assert.equal(foldBlockedWord('Camión'), 'camion');
  assert.equal(foldBlockedWord('ÑANDÚ'), 'nandu');
});

test('accepts a single word of letters or numbers up to 32 characters', () => {
  for (const word of ['spoiler', 'camión', 'l33t', 'ñandú', 'a'.repeat(32)]) {
    assert.ok(isValidBlockedWord(word), word);
  }
  for (const word of ['', 'dos palabras', 'con-guion', 'p.u.t.a', '<@id>', 'a'.repeat(33)]) {
    assert.ok(!isValidBlockedWord(word), word);
  }
});

test('dedupes by the folded key keeping the first spelling and the order', () => {
  assert.deepEqual(dedupeBlockedWords(['camión', 'troll', 'camion', 'troll']), ['camión', 'troll']);
});

test('parseUpdateWordFilter normalizes, dedupes and rejects invalid bodies', () => {
  assert.deepEqual(parseUpdateWordFilter({ words: [' Troll ', 'TROLL', 'Spoiler'] }), {
    words: ['troll', 'spoiler'],
  });
  assert.deepEqual(parseUpdateWordFilter({ words: [] }), { words: [] });
  // 101 entradas que se deduplican a 1 entran: el tope es sobre la lista final.
  assert.deepEqual(parseUpdateWordFilter({ words: Array(101).fill('x') }), { words: ['x'] });

  for (const body of [
    null,
    [],
    {},
    { words: 'troll' },
    { words: [1] },
    { words: ['   '] },
    { words: ['dos palabras'] },
    { words: ['troll'], extra: true },
    { words: Array.from({ length: 101 }, (_, i) => `w${i}`) },
  ]) {
    assert.throws(() => parseUpdateWordFilter(body), BadRequestError, JSON.stringify(body));
  }
});

test('only the owner or a member with ADMINISTRATOR can manage the list', () => {
  const checker = new RoleWordFilterPermissionChecker();
  assert.equal(checker.canManage(true, null), true);
  assert.equal(checker.canManage(false, [{ permissions: ['ADMINISTRATOR'] }]), true);
  assert.equal(
    checker.canManage(false, [{ permissions: ['MANAGE_ROLES', 'SEND_MESSAGES'] }]),
    false,
  );
  assert.equal(checker.canManage(false, []), false);
  assert.equal(checker.canManage(false, null), false);
  // Escalable: otra política de moderación sin tocar el servicio.
  const custom = new RoleWordFilterPermissionChecker(['MANAGE_ROLES']);
  assert.equal(custom.canManage(false, [{ permissions: ['MANAGE_ROLES'] }]), true);
});
