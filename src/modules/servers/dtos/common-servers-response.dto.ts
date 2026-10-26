export interface CommonServerDto {
  id: string;
  name: string;
  iconUrl: string | null;
}

export interface CommonServersResponseDto {
  data: CommonServerDto[];
}
