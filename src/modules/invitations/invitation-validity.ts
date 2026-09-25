export interface InvitationValidityData {
  revokedAt: Date | null;
  expiresAt: Date | null;
  maxUses: number | null;
  uses: number;
}

export const isInvitationActive = (
  invitation: InvitationValidityData,
  now: Date = new Date(),
): boolean =>
  invitation.revokedAt === null &&
  (invitation.expiresAt === null || invitation.expiresAt.getTime() > now.getTime()) &&
  (invitation.maxUses === null || invitation.uses < invitation.maxUses);
