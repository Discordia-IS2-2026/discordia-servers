import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface UpdateThreadInput {
  name?: string;
  archived?: boolean;
  /** Hilo resuelto (estilo Stack Overflow). false también quita la respuesta destacada. */
  resolved?: boolean;
  /** Mensaje del hilo destacado como respuesta; marcarlo deja el hilo resuelto. */
  acceptedMessageId?: string | null;
}

const UPDATE_THREAD_FIELDS = ['name', 'archived', 'resolved', 'acceptedMessageId'];

export const parseUpdateThread = (body: unknown): UpdateThreadInput => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new BadRequestError('body must be a JSON object');
  }
  const data = body as Record<string, unknown>;
  const keys = Object.keys(data);
  if (!keys.length || keys.some((key) => !UPDATE_THREAD_FIELDS.includes(key))) {
    throw new BadRequestError(
      'body must contain name, archived, resolved or acceptedMessageId and no unknown fields',
    );
  }
  const input: UpdateThreadInput = {};
  if ('name' in data) {
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.trim().length > 100) {
      throw new BadRequestError('name must contain between 1 and 100 characters');
    }
    input.name = data.name.trim();
  }
  if ('archived' in data) {
    if (typeof data.archived !== 'boolean') {
      throw new BadRequestError('archived must be a boolean');
    }
    input.archived = data.archived;
  }
  if ('resolved' in data) {
    if (typeof data.resolved !== 'boolean') {
      throw new BadRequestError('resolved must be a boolean');
    }
    input.resolved = data.resolved;
  }
  if ('acceptedMessageId' in data) {
    if (data.acceptedMessageId !== null && !isUuid(data.acceptedMessageId)) {
      throw new BadRequestError('acceptedMessageId must be a UUID or null');
    }
    input.acceptedMessageId = data.acceptedMessageId as string | null;
  }
  if (input.resolved === false && typeof input.acceptedMessageId === 'string') {
    throw new BadRequestError('an unresolved thread cannot have an accepted answer');
  }
  return input;
};
