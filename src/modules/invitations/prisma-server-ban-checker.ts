import type { BanLookup, ServerBanChecker } from './server-ban-checker.js';

export class PrismaServerBanChecker implements ServerBanChecker {
  async isBanned(userId: string, serverId: string, lookup: BanLookup): Promise<boolean> {
    return (await lookup.findBan(serverId, userId)) !== null;
  }
}
