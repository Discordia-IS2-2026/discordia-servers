export interface ServerListItemDto {
  id: string;
  name: string;
  iconUrl: string | null;
  ownerId: string;
}

export interface ServerListResponseDto {
  data: ServerListItemDto[];
}
