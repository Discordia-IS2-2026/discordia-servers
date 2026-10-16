import type { PrismaClient } from '../../generated/prisma/client.js';
import type { ListStaffServersInput } from './dtos/list-staff-servers.dto.js';

// Prisma traduce contains a ILIKE sin escapar comodines; la barra invertida es el escape por defecto de PostgreSQL.
const escapeLikePattern = (value: string): string => value.replace(/[\\%_]/g, '\\$&');

export class StaffRepository {
  constructor(private readonly db: PrismaClient) {}

  // _count se resuelve en la misma consulta, sin una query por servidor.
  listServers(input: ListStaffServersInput) {
    return this.db.server.findMany({
      where: {
        ...(input.q
          ? { name: { contains: escapeLikePattern(input.q), mode: 'insensitive' as const } }
          : {}),
        ...(input.cursor
          ? {
              OR: [
                { createdAt: { lt: input.cursor.createdAt } },
                { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      select: {
        id: true,
        name: true,
        iconUrl: true,
        ownerId: true,
        createdAt: true,
        _count: { select: { memberships: true } },
      },
    });
  }
}
