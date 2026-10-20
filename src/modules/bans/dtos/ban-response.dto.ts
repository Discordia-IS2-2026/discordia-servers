export interface BanResponseDto {
  id: string;
  serverId: string;
  userId: string;
  bannedBy: string;
  reason: string | null;
  createdAt: string;
}

type BanRow = {
  id: string;
  serverId: string;
  userId: string;
  bannedBy: string;
  reason: string | null;
  createdAt: Date;
};

export const toBanResponse = (row: BanRow): BanResponseDto => ({
  id: row.id,
  serverId: row.serverId,
  userId: row.userId,
  bannedBy: row.bannedBy,
  reason: row.reason,
  createdAt: row.createdAt.toISOString(),
});
