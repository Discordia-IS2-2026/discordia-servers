import type { PrismaClient } from '../../generated/prisma/client.js';
import {
  RoleWordFilterPermissionChecker,
  type WordFilterPermissionChecker,
} from './word-filter-permission-checker.js';
import { WordFilterController } from './word-filter.controller.js';
import { WordFilterRepository } from './word-filter.repository.js';
import { WordFilterService } from './word-filter.service.js';

export const createWordFilterController = (
  db: PrismaClient,
  permissionChecker: WordFilterPermissionChecker = new RoleWordFilterPermissionChecker(),
): WordFilterController =>
  new WordFilterController(new WordFilterService(new WordFilterRepository(db), permissionChecker));

export {
  MAX_BLOCKED_WORD_LENGTH,
  MAX_BLOCKED_WORDS,
  foldBlockedWord,
  normalizeBlockedWord,
} from './blocked-words.js';
export { WORD_FILTER_MANAGE_PERMISSIONS } from './word-filter-permission-checker.js';
export { WORD_FILTER_FORBIDDEN_DETAIL } from './word-filter.service.js';
export type { WordFilterResponseDto } from './dtos/word-filter-response.dto.js';
