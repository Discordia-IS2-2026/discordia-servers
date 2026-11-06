import type { PrismaClient } from '../../generated/prisma/client.js';
import { requireServerAdministration } from '../roles/server-administration.js';
import { SERVER_ACTIVITY_PERIOD_DAYS, type ServerActivityPeriod } from './period.js';

export interface MemberGrowthPoint {
  date: string;
  members: number;
}

export interface MemberGrowth {
  serverId: string;
  period: ServerActivityPeriod;
  from: string;
  to: string;
  points: MemberGrowthPoint[];
}

export interface MembershipInterval {
  userId: string;
  joinedAt: Date;
  leftAt: Date | null;
}

/** One snapshot at the end of each UTC day; today's snapshot uses `to`. */
export function dailyMemberCounts(
  intervals: readonly MembershipInterval[],
  from: Date,
  to: Date,
): MemberGrowthPoint[] {
  const points: MemberGrowthPoint[] = [];
  for (let start = from.getTime(); start < to.getTime(); start += 86_400_000) {
    const end = Math.min(start + 86_400_000, to.getTime());
    const active = new Set<string>();
    for (const row of intervals) {
      if (row.joinedAt.getTime() < end && (row.leftAt === null || row.leftAt.getTime() >= end)) {
        active.add(row.userId);
      }
    }
    points.push({ date: new Date(start).toISOString().slice(0, 10), members: active.size });
  }
  return points;
}

export class MemberGrowthService {
  constructor(private readonly db: PrismaClient) {}

  async get(
    serverId: string,
    userId: string,
    period: ServerActivityPeriod,
    to = new Date(),
  ): Promise<MemberGrowth> {
    await requireServerAdministration(
      {
        findServer: (id) => this.db.server.findUnique({ where: { id } }),
        findMembershipWithRoles: (id, actorId) =>
          this.db.membership.findUnique({
            where: { serverId_userId: { serverId: id, userId: actorId } },
            include: {
              roles: {
                where: { role: { serverId: id } },
                include: { role: { select: { permissions: true } } },
              },
            },
          }),
      },
      serverId,
      userId,
      'only the server owner or an administrator can view member growth',
    );

    const days = SERVER_ACTIVITY_PERIOD_DAYS[period];
    const currentDay = Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate());
    const from = new Date(currentDay - (days - 1) * 86_400_000);
    const intervals = await this.db.membershipJoin.findMany({
      where: {
        serverId,
        joinedAt: { lt: to },
        OR: [{ leftAt: null }, { leftAt: { gte: from } }],
      },
      select: { userId: true, joinedAt: true, leftAt: true },
    });
    return {
      serverId,
      period,
      from: from.toISOString(),
      to: to.toISOString(),
      points: dailyMemberCounts(intervals, from, to),
    };
  }
}
