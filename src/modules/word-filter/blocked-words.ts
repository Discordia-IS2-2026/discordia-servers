/** Tope de palabras por servidor (también lo exige el CHECK `Server_blockedWords_max`). */
export const MAX_BLOCKED_WORDS = 100;
/** Largo máximo de cada palabra, en caracteres. */
export const MAX_BLOCKED_WORD_LENGTH = 32;

/**
 * Una palabra prohibida es un único token de letras y números (con sus tildes):
 * messaging bloquea por **palabra completa**, partiendo el mensaje en esos mismos
 * tokens, así que una entrada con espacios o signos nunca podría coincidir.
 */
const WORD_RE = /^[\p{L}\p{M}\p{N}]+$/u;

/** Forma guardada: sin espacios externos, en minúsculas y en NFC. */
export const normalizeBlockedWord = (word: string): string =>
  word.trim().normalize('NFC').toLowerCase();

/**
 * Clave de comparación: minúsculas y sin tildes. Es la misma que usa messaging
 * para comparar, así "camión" y "camion" son la misma palabra.
 */
export const foldBlockedWord = (word: string): string =>
  word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export const isValidBlockedWord = (word: string): boolean =>
  word.length >= 1 && [...word].length <= MAX_BLOCKED_WORD_LENGTH && WORD_RE.test(word);

/**
 * Normaliza y deduplica (por la clave sin tildes, gana la primera), conservando
 * el orden en que las cargó el moderador.
 */
export const dedupeBlockedWords = (words: readonly string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const word of words) {
    const key = foldBlockedWord(word);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(word);
  }
  return result;
};
