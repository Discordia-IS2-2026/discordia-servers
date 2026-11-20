import { BadRequestError } from '../../../http/errors.js';
import {
  dedupeBlockedWords,
  isValidBlockedWord,
  MAX_BLOCKED_WORD_LENGTH,
  MAX_BLOCKED_WORDS,
  normalizeBlockedWord,
} from '../blocked-words.js';

export interface UpdateWordFilterInput {
  words: string[];
}

/**
 * `PUT /servers/{serverId}/word-filter`: `{ "words": string[] }` reemplaza la
 * lista completa. `[]` es válido (apaga el filtro). Si una palabra es inválida no
 * se guarda ninguna.
 */
export const parseUpdateWordFilter = (body: unknown): UpdateWordFilterInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => key !== 'words')) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (!Array.isArray(data.words)) {
    throw new BadRequestError('words must be an array');
  }
  if (!data.words.every((word): word is string => typeof word === 'string')) {
    throw new BadRequestError('words must contain only strings');
  }
  const normalized = data.words.map(normalizeBlockedWord);
  if (!normalized.every(isValidBlockedWord)) {
    throw new BadRequestError(
      `each word must be a single word of letters or numbers, up to ${MAX_BLOCKED_WORD_LENGTH} characters`,
    );
  }
  const words = dedupeBlockedWords(normalized);
  if (words.length > MAX_BLOCKED_WORDS) {
    throw new BadRequestError(`a server can have at most ${MAX_BLOCKED_WORDS} blocked words`);
  }
  return { words };
};
