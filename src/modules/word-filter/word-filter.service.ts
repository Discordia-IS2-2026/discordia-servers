import { ForbiddenError, NotFoundError } from '../../http/errors.js';
import { assertServerNotSuspended } from '../servers/server-suspension.js';
import type { UpdateWordFilterInput } from './dtos/update-word-filter.dto.js';
import type { WordFilterResponseDto } from './dtos/word-filter-response.dto.js';
import type { WordFilterPermissionChecker } from './word-filter-permission-checker.js';
import type {
  WordFilterRepository,
  WordFilterTransactionRepository,
} from './word-filter.repository.js';

export const WORD_FILTER_FORBIDDEN_DETAIL =
  'only the server owner or an administrator can manage the blocked words';

export class WordFilterService {
  constructor(
    private readonly repository: WordFilterRepository,
    private readonly permissionChecker: WordFilterPermissionChecker,
  ) {}

  /** Lista vigente. Solo quien modera: a los miembros no se les revela la lista. */
  get(serverId: string, userId: string): Promise<WordFilterResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await this.authorize(repository, serverId, userId);
      return { serverId, words: server.blockedWords, canManage: true };
    });
  }

  /**
   * Reemplaza la lista completa (CA2). Messaging la lee en cada envío desde
   * check-membership, sin caché: aplica a todo mensaje enviado después del commit.
   */
  update(
    serverId: string,
    userId: string,
    input: UpdateWordFilterInput,
  ): Promise<WordFilterResponseDto> {
    return this.repository.transaction(async (repository) => {
      const server = await this.authorize(repository, serverId, userId);
      const unchanged =
        server.blockedWords.length === input.words.length &&
        server.blockedWords.every((word, index) => word === input.words[index]);
      const words = unchanged
        ? server.blockedWords
        : await repository.updateBlockedWords(serverId, input.words);
      return { serverId, words, canManage: true };
    });
  }

  // Existencia → permiso → suspensión, como el resto de servers: alguien ajeno
  // recibe su 403 habitual aunque el servidor esté suspendido.
  private async authorize(
    repository: WordFilterTransactionRepository,
    serverId: string,
    userId: string,
  ) {
    const server = await repository.findServer(serverId);
    if (!server) throw new NotFoundError('server not found');
    const isOwner = server.ownerId === userId;
    const roles = isOwner ? null : await repository.findMemberRoles(serverId, userId);
    if (!this.permissionChecker.canManage(isOwner, roles)) {
      throw new ForbiddenError(WORD_FILTER_FORBIDDEN_DETAIL);
    }
    assertServerNotSuspended(server);
    return server;
  }
}
