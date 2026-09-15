# Contrato inicial — discordia-servers

- Servicio: `discordia-servers`
- Stack: Node.js + TypeScript + PostgreSQL
- Auth actual: mock temporal
- Auth futura: identidad validada por API Gateway
- Broker: RabbitMQ compartido mediante `discordia-infra`

## Identificadores

Los IDs se representan como `uuid` serializados como string.

Mientras `discordia-users` no esté integrado, el usuario autenticado puede identificarse temporalmente mediante:

```http
X-User-Id: <uuid>
```

La lectura de esta identidad debe estar encapsulada para poder reemplazarla posteriormente por la identidad proveniente del Gateway/JWT.

## Endpoints previstos

### Crear servidor

```http
POST /servers
```

Request:

```json
{
  "name": "Mi servidor"
}
```

Requiere `Content-Type: application/json` y el header temporal `X-User-Id`.
El nombre debe ser un string no vacío y se guarda sin espacios externos. No se
aceptan campos desconocidos.

Comportamiento:

- crea el servidor;
- agrega al creador como miembro;
- lo asigna como owner;
- crea los canales por defecto acordados con el responsable de canales.

La operación debe ser atómica.

Los canales iniciales, ambos sin categoría, son:

- `general`, de tipo `TEXT`, en la posición 0;
- `general-voice`, de tipo `VOICE`, en la posición 1.

Responde **201** con un DTO independiente de Prisma:

```json
{
  "id": "uuid",
  "name": "Mi servidor",
  "ownerId": "uuid",
  "createdAt": "2026-09-15T12:00:00.000Z",
  "updatedAt": "2026-09-15T12:00:00.000Z"
}
```

---

### Crear invitación

```http
POST /servers/{serverId}/invites
```

Request inicial:

```json
{
  "expiresAt": "2026-09-20T20:00:00Z",
  "maxUses": 10
}
```

Debe generar un código no predecible.

La invitación puede contemplar expiración, límite de usos y revocación.

---

### Unirse mediante invitación

```http
POST /invites/{code}/join
```

Comportamiento:

- valida existencia;
- valida expiración;
- valida revocación;
- valida límite de usos;
- crea `Membership`;
- incrementa el contador de usos de forma atómica.

La operación debe ser idempotente para un usuario que ya pertenece al servidor.

---

### Abandonar servidor

```http
DELETE /servers/{serverId}/members/me
```

Regla inicial:

- un miembro normal puede abandonar;
- el owner no puede abandonar mientras siga siendo owner.

Al remover una membresía se podrá publicar:

```text
membership.revoked
```

---

### Transferir ownership

```http
POST /servers/{serverId}/ownership-transfer
```

El flujo exacto de aceptación se definirá antes de implementar la historia.

Solo el owner actual puede iniciar la transferencia.

## Endpoint interno de membresía

Contrato inicial sujeto a coordinación con el responsable de canales/messaging:

```http
GET /internal/channels/{channelId}/membership?userId={userId}
```

Respuesta permitida:

```json
{
  "allowed": true
}
```

Este endpoint será consumido por `discordia-messaging` para validar acceso al canal.

La llamada es síncrona porque se necesita una respuesta inmediata antes de habilitar la conexión realtime.

## Eventos publicados

Contrato inicial:

```text
server.created
membership.added
membership.revoked
ownership.transferred
channel.deleted
server.deleted
```

Todos los eventos deberán contener al menos:

```json
{
  "eventId": "uuid",
  "type": "membership.revoked",
  "occurredAt": "2026-09-14T12:00:00Z"
}
```

Los nombres y payloads definitivos deberán pinnearse en `discordia-docs` antes de que otros servicios dependan de ellos.

## Consistencia e idempotencia

- joins duplicados no deben crear memberships duplicadas;
- el límite de usos de una invitación debe actualizarse atómicamente;
- los eventos serán publicados mediante Transactional Outbox;
- los consumidores deben tolerar duplicados y eventos fuera de orden.
