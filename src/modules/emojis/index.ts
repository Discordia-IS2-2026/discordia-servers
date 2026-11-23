import type { PrismaClient } from '../../generated/prisma/client.js';
import { config } from '../../config/index.js';
import {
  RoleEmojiPermissionChecker,
  type EmojiPermissionChecker,
} from './emoji-permission-checker.js';
import { EmojisController } from './emojis.controller.js';
import { EmojisRepository } from './emojis.repository.js';
import { EmojisService } from './emojis.service.js';
import { HttpMediaObjects, type MediaObjects } from './media-objects.js';

export interface EmojisDependencies {
  permissionChecker?: EmojiPermissionChecker;
  media?: MediaObjects;
  mediaPublicBaseUrl?: string;
}

export const createEmojisController = (
  db: PrismaClient,
  dependencies: EmojisDependencies = {},
): EmojisController =>
  new EmojisController(
    new EmojisService(
      new EmojisRepository(db),
      dependencies.permissionChecker ?? new RoleEmojiPermissionChecker(),
      dependencies.media ?? new HttpMediaObjects(config.media.serviceUrl),
      dependencies.mediaPublicBaseUrl ?? config.media.publicBaseUrl,
    ),
  );

export {
  EMOJI_CONTENT_TYPES,
  MAX_EMOJI_BYTES,
  MAX_EMOJIS_PER_SERVER,
  isValidEmojiName,
} from './custom-emojis.js';
export { EMOJI_MANAGE_PERMISSIONS } from './emoji-permission-checker.js';
export {
  EMOJI_CAPACITY_REACHED,
  EMOJI_FORBIDDEN_DETAIL,
  EMOJI_INVALID_FILE,
  EMOJI_NAME_TAKEN,
} from './emojis.service.js';
export type { MediaObjects, StoredMediaObject } from './media-objects.js';
export type {
  EmojiResponseDto,
  ListEmojisResponseDto,
  ResolvedEmojiDto,
  UsableEmojiDto,
} from './dtos/emoji-response.dto.js';
