/**
 * Lista de palabras prohibidas del servidor. Solo la ve y la edita quien modera
 * (owner o `ADMINISTRATOR`), así que `canManage` siempre es `true`; viaja igual
 * para que la UI no tenga que deducirlo.
 */
export interface WordFilterResponseDto {
  serverId: string;
  words: string[];
  canManage: true;
}
