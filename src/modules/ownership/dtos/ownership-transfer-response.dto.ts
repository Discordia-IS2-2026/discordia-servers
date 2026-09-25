import type { OwnershipTransfer } from '../../../generated/prisma/client.js';

export interface OwnershipTransferResponseDto {
  id: string;
  serverId: string;
  fromOwnerId: string;
  toUserId: string;
  status: 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLED';
  createdAt: string;
  resolvedAt: string | null;
}

export const toOwnershipTransferResponse = (
  transfer: OwnershipTransfer,
): OwnershipTransferResponseDto => ({
  id: transfer.id,
  serverId: transfer.serverId,
  fromOwnerId: transfer.fromOwnerId,
  toUserId: transfer.toUserId,
  status: transfer.status,
  createdAt: transfer.createdAt.toISOString(),
  resolvedAt: transfer.resolvedAt?.toISOString() ?? null,
});

export interface UserOwnershipTransferItemDto extends OwnershipTransferResponseDto {
  serverName: string;
  serverIconUrl: string | null;
}

export interface UserOwnershipTransfersResponseDto {
  data: UserOwnershipTransferItemDto[];
}

export const toUserOwnershipTransferItem = (
  transfer: OwnershipTransfer & { server: { name: string; iconUrl: string | null } },
): UserOwnershipTransferItemDto => ({
  ...toOwnershipTransferResponse(transfer),
  serverName: transfer.server.name,
  serverIconUrl: transfer.server.iconUrl,
});
