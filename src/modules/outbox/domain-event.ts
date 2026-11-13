export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
export type JsonObject = { readonly [key: string]: JsonValue };

export interface DomainEvent<TPayload extends JsonObject = JsonObject> {
  eventId: string;
  type: string;
  occurredAt: Date;
  payload: TPayload;
}

export type ServerCreatedPayload = {
  serverId: string;
  name: string;
  iconUrl: string | null;
  ownerId: string;
  createdAt: string;
};

/**
 * Snapshot after a server settings edit. `changedFields` lists what this edit
 * changed; name/iconUrl/bannerUrl always carry the current values so a consumer
 * can apply the newest event (by `updatedAt`) without merging partial patches.
 */
export type ServerUpdatedPayload = {
  serverId: string;
  name: string;
  iconUrl: string | null;
  bannerUrl: string | null;
  changedFields: ('name' | 'iconUrl' | 'bannerUrl')[];
  updatedBy: string;
  updatedAt: string;
};

export type ServerUpdatedEvent = DomainEvent<ServerUpdatedPayload> & {
  type: 'server.updated';
};

export type MembershipAddedPayload = {
  membershipId: string;
  serverId: string;
  userId: string;
  joinedAt: string;
};

export type ServerCreatedEvent = DomainEvent<ServerCreatedPayload> & {
  type: 'server.created';
};

export type MembershipAddedEvent = DomainEvent<MembershipAddedPayload> & {
  type: 'membership.added';
};

export type MembershipRevokedReason = 'LEFT' | 'BANNED' | 'KICKED';

export type MembershipRevokedPayload = {
  membershipId: string;
  serverId: string;
  userId: string;
  revokedAt: string;
  reason: MembershipRevokedReason;
};

export type MembershipRevokedEvent = DomainEvent<MembershipRevokedPayload> & {
  type: 'membership.revoked';
};

export type InitialServerDomainEvent = ServerCreatedEvent | MembershipAddedEvent;

export type InvitationCreatedPayload = {
  invitationId: string;
  serverId: string;
  createdBy: string;
  expiresAt: string | null;
  maxUses: number | null;
  createdAt: string;
};

export type InvitationRevokedPayload = {
  invitationId: string;
  serverId: string;
  revokedBy: string;
  revokedAt: string;
};

export type InvitationCreatedEvent = DomainEvent<InvitationCreatedPayload> & {
  type: 'invitation.created';
};

export type InvitationRevokedEvent = DomainEvent<InvitationRevokedPayload> & {
  type: 'invitation.revoked';
};

export type InvitationDomainEvent = InvitationCreatedEvent | InvitationRevokedEvent;

export type OwnershipTransferredPayload = {
  transferId: string;
  serverId: string;
  previousOwnerId: string;
  newOwnerId: string;
  transferredAt: string;
};

export type OwnershipTransferredEvent = DomainEvent<OwnershipTransferredPayload> & {
  type: 'ownership.transferred';
};

export type ServerSuspendedPayload = {
  serverId: string;
  suspensionId: string;
  suspendedBy: string;
  suspendedAt: string;
  reason: string;
  /** Canales del servidor: messaging no conoce la relación canal → servidor. */
  channelIds: string[];
};

export type ServerSuspendedEvent = DomainEvent<ServerSuspendedPayload> & {
  type: 'server.suspended';
};

export type ServerReactivatedPayload = {
  serverId: string;
  suspensionId: string;
  reactivatedBy: string;
  reactivatedAt: string;
};

export type ServerReactivatedEvent = DomainEvent<ServerReactivatedPayload> & {
  type: 'server.reactivated';
};

/**
 * Avisos a los moderadores, que notifications reenvía por socket a cada uno de
 * `reviewerIds` (calculados acá: notifications no conoce los roles). Solo ids:
 * ni el motivo ni el contenido del mensaje salen de servers.
 */
export type ReportCreatedPayload = {
  reportId: string;
  serverId: string;
  targetType: 'MESSAGE' | 'USER';
  reviewerIds: string[];
  createdAt: string;
};

export type ReportCreatedEvent = DomainEvent<ReportCreatedPayload> & {
  type: 'report.created';
};

export type ReportResolvedPayload = {
  reportId: string;
  serverId: string;
  status: 'RESOLVED' | 'DISMISSED';
  resolvedBy: string;
  reviewerIds: string[];
  resolvedAt: string;
};

export type ReportResolvedEvent = DomainEvent<ReportResolvedPayload> & {
  type: 'report.resolved';
};
