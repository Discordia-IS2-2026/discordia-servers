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
