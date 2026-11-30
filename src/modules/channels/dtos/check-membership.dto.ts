import { BadRequestError } from '../../../http/errors.js';
import { isUuid } from '../../../http/identity.js';

export interface CheckMembershipInput {
  channelId: string;
  userId: string;
}

export interface CheckMembershipResponseDto {
  /** True only when permissions contains VIEW_CHANNEL. */
  allowed: boolean;
  /*Servidor al que pertenece el canal (lo usa Messaging para sus eventos). */
  serverId: string;
  /*tipo del canal; Voice exige 'VOICE'. */
  channelType: 'TEXT' | 'VOICE' | 'THREAD';
  /* Permisos base + overrides de este canal; pueden existir sin VIEW_CHANNEL. */
  permissions: string[];
  /**
   * Palabras prohibidas del servidor (`Server.blockedWords`). Messaging rechaza
   * los mensajes que las contengan. `[]` si `allowed` es `false`.
   */
  blockedWords: string[];
  /**
   * Fin del aislamiento temporal vigente (ISO 8601, UTC). Solo aparece mientras
   * está aislado (campo aditivo: ausente = no aislado). En ese caso `permissions`
   * ya viene sin SEND_MESSAGES/MENTION_*; voice lo usa para no dejarlo publicar audio.
   */
  timedOutUntil?: string;
  /**
   * Nombres del servidor y del canal, solo si `allowed` (campos aditivos).
   * Messaging los guarda al reenviar un mensaje, para mostrar de dónde viene a
   * quien no está en ese servidor.
   */
  serverName?: string;
  channelName?: string;
  /**
   * Solo en hilos (`channelType: 'THREAD'`): el canal del que salió. Messaging lo
   * reenvía en `message.created` para que notifications aplique al hilo las
   * preferencias de notificación de su canal. Campo aditivo: ausente fuera de un hilo.
   */
  parentChannelId?: string;
}

export const parseCheckMembership = (
  channelId: string | undefined,
  query: URLSearchParams,
): CheckMembershipInput => {
  if (!isUuid(channelId)) throw new BadRequestError('channelId must be a UUID');
  if ([...query.keys()].some((key) => key !== 'userId')) {
    throw new BadRequestError('query contains unknown fields');
  }
  const userIds = query.getAll('userId');
  if (userIds.length !== 1 || !isUuid(userIds[0])) {
    throw new BadRequestError('userId must be a single UUID query parameter');
  }
  return { channelId, userId: userIds[0] };
};
