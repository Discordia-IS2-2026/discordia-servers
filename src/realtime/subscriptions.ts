import type { PrismaClient } from '../generated/prisma/client.js';
import { isServerSuspended } from '../modules/servers/server-suspension.js';
import {
  REALTIME_EXCHANGE,
  orderRoutingKey,
  parseSubscriptionLogin,
  type RevocationCheck,
} from './protocol.js';

/** Revoke cached broker permissions before delivering the next server event. */
export class RabbitSubscriptions {
  private readonly authorization: string;
  constructor(
    private readonly managementUrl: string,
    amqpUrl: string,
    private readonly db: PrismaClient,
    private readonly isRevoked: RevocationCheck,
    private readonly request: typeof fetch = fetch,
  ) {
    const url = new URL(amqpUrl);
    this.authorization = `Basic ${Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64')}`;
  }

  async beforePublish(serverId: string): Promise<void> {
    // Bindings come from the broker's routing table, not delayed connection statistics.
    const bindings = (await this.call(
      `/api/exchanges/%2F/${REALTIME_EXCHANGE}/bindings/source`,
    )) as {
      destination: string;
      destination_type: string;
      routing_key: string;
    }[];
    const targets = bindings
      .filter(
        (binding) =>
          binding.destination_type === 'queue' && binding.routing_key === orderRoutingKey(serverId),
      )
      .map((binding) => ({
        login: binding.destination,
        identity: parseSubscriptionLogin(binding.destination),
      }))
      .filter((target) => target.identity?.serverId === serverId);
    if (!targets.length) return;
    const [server, members] = await Promise.all([
      this.db.server.findUnique({ where: { id: serverId } }),
      this.db.membership.findMany({ where: { serverId }, select: { userId: true } }),
    ]);
    const permitted = new Set(members.map((member) => member.userId));
    if (server) permitted.add(server.ownerId);
    await Promise.all(
      targets.map(async ({ login, identity }) => {
        if (!identity) return;
        // Un servidor suspendido no tiene espectadores válidos: se cierran todas.
        if (
          !server ||
          isServerSuspended(server) ||
          !permitted.has(identity.userId) ||
          identity.expiresAt <= Date.now() / 1000 ||
          (await this.isRevoked(identity.userId, identity.issuedAt))
        ) {
          await this.call(`/api/connections/username/${encodeURIComponent(login)}`, 'DELETE');
        }
      }),
    );
  }

  private async call(path: string, method = 'GET'): Promise<unknown> {
    const response = await this.request(`${this.managementUrl.replace(/\/$/, '')}${path}`, {
      method,
      headers: { authorization: this.authorization },
      signal: AbortSignal.timeout(5000),
    });
    if (method === 'DELETE' && (response.status === 204 || response.status === 404)) return;
    if (!response.ok) throw new Error(`RabbitMQ subscription check failed: ${response.status}`);
    return response.json();
  }
}
