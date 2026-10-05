export interface BanLookup {
  findBan(serverId: string, userId: string): Promise<unknown>;
}

export interface ServerBanChecker {
  // lookup consulta dentro de la transacción del llamador para no perder un ban concurrente.
  isBanned(userId: string, serverId: string, lookup: BanLookup): Promise<boolean>;
}
