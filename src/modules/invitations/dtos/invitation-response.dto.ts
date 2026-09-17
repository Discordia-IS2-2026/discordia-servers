export interface InvitationResponseDto {
  id: string;
  serverId: string;
  code: string;
  createdBy: string;
  expiresAt: string | null;
  maxUses: number | null;
  uses: number;
  revokedAt: string | null;
  createdAt: string;
}
