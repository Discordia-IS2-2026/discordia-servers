import type { PrismaClient } from '../../generated/prisma/client.js';
import { loggerFor } from '../../logging/logger.js';

const logger = loggerFor('outbox-prune');

// Lo único que todavía tiene que salir de un servidor borrado son sus eventos de borrado.
const DELETION_EVENT_TYPES = ['server.deleted', 'channel.deleted'];

/**
 * Limpia la outbox de un servidor eliminado: server.created guarda su nombre e
 * ícono, y sin esto quedaba para siempre. Se borra todo lo del servidor salvo los
 * eventos de borrado pendientes, que todavía tienen que llegar a los consumidores:
 * - los ya publicados no sirven para nada;
 * - los pendientes que no son de borrado (membership.added, invitation.created,
 *   server.created…) quedaron obsoletos: server.deleted pisa su efecto en todos
 *   los consumidores. Además server.created e invitation.created no tienen ninguna
 *   cola bindeada, así que con mandatory nunca se publican y se reintentan para
 *   siempre: si no se borraran acá, el nombre del servidor no se iría nunca.
 *
 * Corre después del commit y fuera de la transacción Serializable a propósito:
 * el filtro por payload recorre la tabla OutboxEvent, y dentro de esa transacción
 * tomaría un predicate lock sobre toda la tabla, chocando con cualquier evento
 * que escriba en paralelo otro servidor. Es best effort: si falla, el borrado ya
 * está confirmado y solo queda ese resto (se loguea).
 */
export const pruneDeletedServerEvents = async (
  db: PrismaClient,
  serverId: string,
): Promise<void> => {
  try {
    await db.outboxEvent.deleteMany({
      where: {
        payload: { path: ['serverId'], equals: serverId },
        OR: [{ publishedAt: { not: null } }, { type: { notIn: DELETION_EVENT_TYPES } }],
      },
    });
  } catch (error) {
    logger.warn({ err: error, serverId }, 'could not prune the outbox of a deleted server');
  }
};
