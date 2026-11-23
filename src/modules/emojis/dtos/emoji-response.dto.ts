/** Un emoji personalizado tal como lo ven los clientes. */
export interface EmojiResponseDto {
  id: string;
  serverId: string;
  name: string;
  url: string;
  animated: boolean;
  createdBy: string;
  createdAt: string;
}

/** `GET /servers/{serverId}/emojis`: los activos, la capacidad y si el actor administra. */
export interface ListEmojisResponseDto {
  serverId: string;
  emojis: EmojiResponseDto[];
  capacity: number;
  canManage: boolean;
}

/**
 * `GET /servers/emojis?ids=`: para dibujar mensajes y reacciones. Incluye los
 * eliminados (`available: false`) para que el contenido histórico se siga viendo.
 */
export interface ResolvedEmojiDto {
  id: string;
  serverId: string;
  name: string;
  url: string;
  animated: boolean;
  available: boolean;
}

/** `GET /internal/emojis?ids=&userId=`: solo los que ese usuario puede usar ahora. */
export interface UsableEmojiDto {
  id: string;
  serverId: string;
  name: string;
  animated: boolean;
}
