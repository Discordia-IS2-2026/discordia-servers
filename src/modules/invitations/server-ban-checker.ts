export interface ServerBanChecker {
  isBanned(userId: string, serverId: string): Promise<boolean>;
}
