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
