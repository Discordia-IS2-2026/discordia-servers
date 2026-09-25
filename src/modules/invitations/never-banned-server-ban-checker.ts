import type { ServerBanChecker } from './server-ban-checker.js';

export class NeverBannedServerBanChecker implements ServerBanChecker {
  async isBanned(): Promise<boolean> {
    return false;
  }
}
