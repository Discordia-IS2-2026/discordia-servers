export interface BanServerContext {
  id: string;
  ownerId: string;
}

export interface BanPermissionChecker {
  // También debe rechazar objetivos con un rol igual o superior al del actor.
  canBan(actorId: string, targetUserId: string, server: BanServerContext): Promise<boolean>;
  canListBans(actorId: string, server: BanServerContext): Promise<boolean>;
  canRevoke(actorId: string, server: BanServerContext): Promise<boolean>;
}
