import type { PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../http/errors.js';
import { serverActivityWindow, type ServerActivityPeriod } from './period.js';

const CHANNEL_BATCH_SIZE = 200;

interface MessageActivity {
  messagesSent: number;
  messageIds: string[];
  activeUserIds: string[];
}

export interface PlatformMetrics {
  period: ServerActivityPeriod;
  from: string;
  to: string;
  activeUsers: number;
  serversCreated: number;
  messagesSent: number;
}

/** Activity means a distinct author of a server message in the selected interval. */
export class PlatformMetricsService {
  constructor(
    private readonly db: PrismaClient,
    private readonly messagingUrl: string | undefined = process.env.MESSAGING_SERVICE_URL,
    private readonly internalToken: string | undefined = process.env.ACTIVITY_SERVICE_TOKEN,
    private readonly request: typeof fetch = fetch,
  ) {}

  async get(period: ServerActivityPeriod): Promise<PlatformMetrics> {
    if (!this.messagingUrl || !this.internalToken) {
      throw new HttpError(503, 'activity metrics are not configured');
    }

    const { from, to } = serverActivityWindow(period);
    const [serversCreated, servers, channels] = await Promise.all([
      this.db.serverCreation.count({ where: { createdAt: { gte: from, lt: to } } }),
      this.db.serverCreation.findMany({ select: { id: true } }),
      this.db.channel.findMany({ where: { type: 'TEXT' }, select: { id: true, serverId: true } }),
    ]);

    const channelsByServer = new Map<string, string[]>();
    for (const channel of channels) {
      const ids = channelsByServer.get(channel.serverId) ?? [];
      ids.push(channel.id);
      channelsByServer.set(channel.serverId, ids);
    }

    const activeUsers = new Set<string>();
    const messages = new Set<string>();
    for (const { id: serverId } of servers) {
      const channelIds = channelsByServer.get(serverId) ?? [];
      // Query the archive even if the server has no current channels: deleted
      // channels still contributed messages during the selected period.
      for (let index = 0; index < Math.max(channelIds.length, 1); index += CHANNEL_BATCH_SIZE) {
        let response: Response;
        try {
          response = await this.request(
            `${this.messagingUrl.replace(/\/$/, '')}/internal/activity-messages`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-internal-token': this.internalToken,
              },
              body: JSON.stringify({
                serverId,
                includeArchive: index === 0,
                channelIds: channelIds.slice(index, index + CHANNEL_BATCH_SIZE),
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
        for (const id of activity.messageIds) messages.add(id);
        for (const id of activity.activeUserIds) activeUsers.add(id);
      }
    }

    return {
      period,
      from: from.toISOString(),
      to: to.toISOString(),
      activeUsers: activeUsers.size,
      serversCreated,
      messagesSent: messages.size,
    };
  }
}
