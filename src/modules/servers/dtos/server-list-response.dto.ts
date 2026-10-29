import type { ServerStatus } from '../server-suspension.js';

export interface ServerListItemDto {
  id: string;
  name: string;
  iconUrl: string | null;
  bannerUrl: string | null;
  ownerId: string;
  status: ServerStatus;
}

export interface ServerListResponseDto {
  data: ServerListItemDto[];
}
