import type {
  Channel,
  ThreadRename,
  ThreadResolutionEvent,
} from '../../../generated/prisma/client.js';
import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';
import type { ChannelResponseDto } from './channel-response.dto.js';
import { toChannelResponse } from './channel-response.dto.js';

export interface CreateThreadInput {
  name: string;
  sourceMessageId: string | null;
}

export const parseCreateThread = (body: unknown): CreateThreadInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  if (Object.keys(data).some((key) => !['name', 'sourceMessageId'].includes(key))) {
    throw new BadRequestError('body contains unknown fields');
  }
  if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
    throw new BadRequestError('name must contain between 1 and 100 characters');
  }
  if (
    data.sourceMessageId !== undefined &&
    data.sourceMessageId !== null &&
    !isUuid(data.sourceMessageId)
  ) {
    throw new BadRequestError('sourceMessageId must be a UUID or null');
  }
  return {
    name: data.name.trim(),
    sourceMessageId: (data.sourceMessageId as string | null | undefined) ?? null,
  };
};

export interface ThreadResponseDto extends ChannelResponseDto {
  parentChannelId: string;
  ownerId: string;
  archived: boolean;
  archivedAt: string | null;
  sourceMessageId: string | null;
  /** Marcado como resuelto por quien inició el hilo. */
  resolved: boolean;
  resolvedAt: string | null;
  /** Mensaje del hilo destacado como respuesta (null si no hay). */
  acceptedMessageId: string | null;
  effectivePermissions: string[];
  /** Renombres en orden cronológico, para los avisos del sistema dentro del hilo. */
  renames: ThreadRenameResponseDto[];
  /** Resoluciones en orden cronológico, para los avisos del sistema dentro del hilo. */
  resolutionEvents: ThreadResolutionEventResponseDto[];
}

export interface ThreadResolutionEventResponseDto {
  id: string;
  actorId: string;
  kind: 'RESOLVED' | 'ANSWER_ACCEPTED' | 'REOPENED';
  /** Mensaje destacado (solo ANSWER_ACCEPTED). */
  messageId: string | null;
  createdAt: string;
}

export interface ThreadRenameResponseDto {
  id: string;
  actorId: string;
  name: string;
  createdAt: string;
}

export const toThreadResponse = (
  thread: Channel & {
    threadRenames?: ThreadRename[];
    threadResolutionEvents?: ThreadResolutionEvent[];
  },
  effectivePermissions: string[],
  renames: ThreadRename[] = thread.threadRenames ?? [],
  resolutionEvents: ThreadResolutionEvent[] = thread.threadResolutionEvents ?? [],
): ThreadResponseDto => {
  if (!thread.parentChannelId || !thread.ownerId) {
    throw new Error('thread metadata is incomplete');
  }
  return {
    ...toChannelResponse(thread),
    parentChannelId: thread.parentChannelId,
    ownerId: thread.ownerId,
    archived: thread.archived,
    archivedAt: thread.archivedAt?.toISOString() ?? null,
    sourceMessageId: thread.sourceMessageId,
    resolved: thread.resolved,
    resolvedAt: thread.resolvedAt?.toISOString() ?? null,
    acceptedMessageId: thread.acceptedMessageId,
    effectivePermissions,
    renames: renames.map((rename) => ({
      id: rename.id,
      actorId: rename.actorId,
      name: rename.name,
      createdAt: rename.createdAt.toISOString(),
    })),
    resolutionEvents: resolutionEvents.map((event) => ({
      id: event.id,
      actorId: event.actorId,
      kind: event.kind,
      messageId: event.messageId,
      createdAt: event.createdAt.toISOString(),
    })),
  };
};
