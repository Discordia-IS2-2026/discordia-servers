import type { Channel } from '../../../generated/prisma/client.js';

export interface ChannelResponseDto {
  id: string;
  serverId: string;
  name: string;
  type: 'TEXT' | 'VOICE' | 'THREAD';
  topic: string | null;
  categoryId: string | null;
  position: number;
  createdAt: string;
}

/** Public navigation snapshot, scoped to the authenticated actor. */
export interface VisibleChannelResponseDto extends ChannelResponseDto {
  effectivePermissions: string[];
}

export const toChannelResponse = (channel: Channel): ChannelResponseDto => ({
  id: channel.id,
  serverId: channel.serverId,
  name: channel.name,
  type: channel.type,
  topic: channel.topic,
  categoryId: channel.categoryId,
  position: channel.position,
  createdAt: channel.createdAt.toISOString(),
});
