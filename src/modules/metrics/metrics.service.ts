import type { PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../http/errors.js';
import { requireServerAdministration } from '../roles/server-administration.js';
import { serverActivityWindow, type ServerActivityPeriod } from './period.js';

const CHANNEL_BATCH_SIZE = 200;

interface MessageActivity {
  messagesSent: number;
  messageIds: string[];
  activeUserIds: string[];
}

export interface ServerActivityMetrics {
  serverId: string;
  period: ServerActivityPeriod;
  from: string;
  to: string;
  activeMembers: number;
  messagesSent: number;
  newMembers: number;
  hasActivity: boolean;
}

export class MetricsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly messagingUrl: string | undefined = process.env.MESSAGING_SERVICE_URL,
    private readonly internalToken: string | undefined = process.env.ACTIVITY_SERVICE_TOKEN,
    private readonly request: typeof fetch = fetch,
  ) {}

  async get(
    serverId: string,
    userId: string,
    period: ServerActivityPeriod,
  ): Promise<ServerActivityMetrics> {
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
      'only the server owner or an administrator can view activity metrics',
    );

    if (!this.messagingUrl || !this.internalToken) {
      throw new HttpError(503, 'activity metrics are not configured');
    }

    const { from, to } = serverActivityWindow(period);
    const [joins, channels] = await Promise.all([
      this.db.$queryRaw<{ count: bigint }[]>`
        SELECT COUNT(*)::bigint AS count FROM "MembershipJoin"
        WHERE "serverId" = ${serverId} AND "joinedAt" >= ${from} AND "joinedAt" < ${to}
      `,
      this.db.channel.findMany({
        where: { serverId, type: 'TEXT' },
        select: { id: true },
      }),
    ]);
    const newMembers = Number(joins[0]?.count ?? 0n);
    const activeUsers = new Set<string>();
    const messageIds = new Set<string>();

    for (let index = 0; index < Math.max(channels.length, 1); index += CHANNEL_BATCH_SIZE) {
      const channelIds = channels.slice(index, index + CHANNEL_BATCH_SIZE).map(({ id }) => id);
      let response: Response;
      try {
        response = await this.request(
          `${this.messagingUrl.replace(/\/$/, '')}/internal/activity-messages`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-internal-token': this.internalToken },
            body: JSON.stringify({
              serverId,
              includeArchive: index === 0,
              channelIds,
              from: from.toISOString(),
              to: to.toISOString(),
            }),
            signal: AbortSignal.timeout(30_000),
          },
        );
      } catch {
        throw new HttpError(503, 'message activity is unavailable');
      }
      if (!response.ok) throw new HttpError(503, 'message activity is unavailable');
      let activity: MessageActivity;
      try {
        activity = (await response.json()) as MessageActivity;
      } catch {
        throw new HttpError(503, 'message activity is unavailable');
      }
      if (
        !Number.isSafeInteger(activity?.messagesSent) ||
        activity.messagesSent < 0 ||
        !Array.isArray(activity.messageIds) ||
        activity.messageIds.length !== activity.messagesSent ||
        !activity.messageIds.every((id) => typeof id === 'string') ||
        !Array.isArray(activity.activeUserIds) ||
        !activity.activeUserIds.every((id) => typeof id === 'string')
      ) {
        throw new HttpError(503, 'message activity is unavailable');
      }
      for (const id of activity.messageIds) messageIds.add(id);
      for (const id of activity.activeUserIds) activeUsers.add(id);
    }

    const messagesSent = messageIds.size;

    return {
      serverId,
      period,
      from: from.toISOString(),
      to: to.toISOString(),
      activeMembers: activeUsers.size,
      messagesSent,
      newMembers,
      hasActivity: messagesSent > 0 || newMembers > 0 || activeUsers.size > 0,
    };
  }
}
