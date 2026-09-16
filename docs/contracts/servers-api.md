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
  "name": "Mi servidor",
  "iconUrl": "https://media.discordia.test/server-icon.png"
}
```

Requiere `Content-Type: application/json` y el header temporal `X-User-Id`.
El nombre debe contener entre 1 y 100 caracteres luego de quitar los espacios
externos. El máximo de 100 es una decisión del equipo para US 6; no estaba
definido numéricamente en el enunciado original. No se aceptan campos
desconocidos.

`iconUrl` es opcional y admite un string no vacío o `null`. Este servicio solo
persiste la referencia. El upload y la validación real de formato MIME, tamaño
y contenido corresponden a `discordia-media` mediante presigned upload cuando
esa integración esté disponible. Por ahora no se presupone un formato URL más
específico.

Comportamiento:

- crea el servidor;
- agrega al creador como miembro;
- lo asigna como owner;
- crea los canales por defecto acordados con el responsable de canales.
- persiste `server.created` y `membership.added` en la outbox.

La operación completa, incluida la outbox, es atómica.

Los canales iniciales, ambos sin categoría, son:

- `general`, de tipo `TEXT`, en la posición 0;
- `general-voice`, de tipo `VOICE`, en la posición 1.

Responde **201** con un DTO independiente de Prisma:

```json
{
  "id": "uuid",
  "name": "Mi servidor",
  "iconUrl": "https://media.discordia.test/server-icon.png",
  "ownerId": "uuid",
  "createdAt": "2026-09-15T12:00:00.000Z",
  "updatedAt": "2026-09-15T12:00:00.000Z"
}
```

Si se omite el ícono, `iconUrl` se devuelve como `null`.

## Modelo `Server`

- `id`: UUID generado por el servicio;
- `name`: `VARCHAR(100)`, obligatorio;
- `iconUrl`: `TEXT NULL`, referencia opcional a media;
- `ownerId`: referencia externa al usuario owner;
- `createdAt` y `updatedAt`: timestamps administrados por persistencia.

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

## Eventos de dominio iniciales

La creación de servidor persiste estos eventos en `OutboxEvent`. Todavía no se
publican a RabbitMQ y no se asume que existan consumidores externos. Los
contratos deberán pinnearse en `discordia-docs` antes de que otro servicio
dependa de ellos.

### `server.created`

```json
{
  "eventId": "uuid",
  "type": "server.created",
  "occurredAt": "2026-09-16T12:00:00.000Z",
  "payload": {
    "serverId": "uuid",
    "name": "Mi servidor",
    "iconUrl": "https://media.discordia.test/server-icon.png",
    "ownerId": "uuid",
    "createdAt": "2026-09-16T12:00:00.000Z"
  }
}
```

En `server.created`, `iconUrl` también se incluye como `null` cuando el
servidor se crea sin ícono.

### `membership.added`

```json
{
  "eventId": "uuid",
  "type": "membership.added",
  "occurredAt": "2026-09-16T12:00:00.000Z",
  "payload": {
    "membershipId": "uuid",
    "serverId": "uuid",
    "userId": "uuid",
    "joinedAt": "2026-09-16T12:00:00.000Z"
  }
}
```

La columna `OutboxEvent.id` corresponde a `eventId`. `occurredAt` conserva el
momento del evento de dominio y `createdAt` registra cuándo se insertó la fila
en la outbox. Los timestamps incluidos en el payload se serializan como strings
ISO 8601.

Otros eventos previstos, aún sin implementar, incluyen
`membership.revoked`, `ownership.transferred`, `channel.deleted` y
`server.deleted`.

## Consistencia e idempotencia

- joins duplicados no deben crear memberships duplicadas;
- el límite de usos de una invitación debe actualizarse atómicamente;
- los eventos se persisten mediante Transactional Outbox y serán publicados
  por un worker futuro;
- los consumidores deben tolerar duplicados y eventos fuera de orden.
