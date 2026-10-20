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

## Errores HTTP

Los errores de los endpoints usan `application/problem+json` y contienen
`type`, `title`, `status`, `detail` e `instance`. `instance` es el pathname sin
query string. Para errores inesperados, el cliente recibe el detalle genérico
`internal server error`; la causa real se registra únicamente en logs.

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

### Listar servidores del usuario actual

```http
GET /servers/me
X-User-Id: <uuid>
```

La identidad se obtiene exclusivamente del contexto autenticado temporal; no
se acepta un `userId` por path o query. Devuelve solamente servidores para los
que existe una Membership del usuario:

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Mi servidor",
      "iconUrl": null,
      "ownerId": "uuid",
      "status": "active"
    }
  ]
}
```

`status` vale `active` o `suspended`. Un servidor suspendido por el staff se
sigue listando para que el cliente lo muestre como tal, pero todos sus
endpoints responden **403** (ver [Suspensión de servidor](#suspensión-de-servidor)).

Sin memberships responde **200** con `{ "data": [] }`. El orden estable es
`Membership.joinedAt ASC`, seguido por `serverId ASC`. No hay paginación por
decisión del alcance actual. La consulta no modifica Membership ni genera
eventos. Sin identidad responde **401** mediante Problem Details.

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

Request:

```json
{
  "expiresAt": "2026-09-20T20:00:00.000Z",
  "maxUses": 10
}
```

Ambos campos son opcionales y admiten `null`. `expiresAt`, cuando se informa,
debe ser estrictamente futuro. `maxUses` debe ser un entero mayor que cero.
No se aceptan campos desconocidos.

El código se genera con 24 bytes criptográficamente seguros codificados como
base64url: tiene 32 caracteres, es apto para URL y se trata como un secreto
bearer. El índice único de PostgreSQL garantiza unicidad y una colisión se
reintenta hasta tres veces. Por ahora se devuelve únicamente el código; la URL
pública se definirá con Gateway/frontend.

Responde **201**:

```json
{
  "id": "uuid",
  "serverId": "uuid",
  "code": "32-caracteres-base64url",
  "createdBy": "uuid",
  "expiresAt": "2026-09-20T20:00:00.000Z",
  "maxUses": 10,
  "uses": 0,
  "revokedAt": null,
  "createdAt": "2026-09-16T12:00:00.000Z"
}
```

### Revocar invitación

```http
DELETE /servers/{serverId}/invites/{invitationId}
```

Asigna `revokedAt` y responde **200** con el mismo DTO. La operación es
idempotente: una segunda revocación conserva el timestamp y no genera otro
evento. Una invitación de otro servidor se responde como inexistente.

La autorización de ambas operaciones depende de `InvitePermissionChecker`.
La implementación actual `AllowAllInvitePermissionChecker` permite todo de
forma explícitamente temporal y debe reemplazarse en la US de roles/permisos.

## Modelo `Invitation`

- `id`: UUID;
- `serverId`: servidor propietario de la invitación;
- `code`: secreto bearer único;
- `createdBy`: ID externo del usuario creador;
- `expiresAt`: timestamp nullable;
- `maxUses`: entero positivo nullable;
- `uses`: contador, inicialmente 0;
- `revokedAt`: timestamp nullable, inicialmente null;
- `createdAt`: timestamp de persistencia.

Una invitación está activa solamente cuando no fue revocada, no expiró y no
alcanzó su límite: `maxUses == null || uses < maxUses`. La expiración exacta
también se considera inválida.

Crear y revocar persisten respectivamente `invitation.created` e
`invitation.revoked` mediante la outbox, en la misma transacción que el cambio
de negocio. El código bearer no se incluye en esos eventos.

---

### Preview de invitación

```http
GET /invites/{code}
X-User-Id: <uuid>
```

Requiere identidad mediante el mecanismo temporal actual. El frontend debe
redirigir a login cuando no haya sesión y regresar luego a esta preview. Sin
identidad responde **401** mediante Problem Details.

Una invitación disponible responde **200** con la proyección mínima:

```json
{
  "serverId": "uuid",
  "serverName": "Mi servidor",
  "serverIconUrl": null
}
```

No devuelve el código, usos, límite, creador ni información administrativa.
Tampoco incrementa `uses`, crea Membership, escribe outbox, abre una
transacción ni modifica la invitación. Una invitación inexistente, malformada,
revocada, expirada o agotada responde el mismo **404** genérico.

La preview no reserva la invitación. Es correcto que ocurra esta secuencia:

1. `GET /invites/{code}` indica que está disponible.
2. Otro usuario consume el último uso.
3. `POST /invites/{code}/join` responde que ya no está disponible.

El `POST` de join siempre revalida dentro de una transacción `Serializable`;
por lo tanto es la autoridad final.

---

### Unirse mediante invitación

```http
POST /invites/{code}/join
```

Comportamiento:

- requiere el header temporal `X-User-Id` y no recibe body;
- busca la invitación por código mediante Prisma dentro de una transacción
  `Serializable`; los conflictos de escritura (`P2034` o `TransactionWriteConflict` del adaptador) reintentan la transacción completa
  hasta un máximo de ocho intentos, con espera incremental;
- para un usuario nuevo, valida revocación, expiración y límite de usos después
  de leer la invitación en cada intento;
- verifica bans mediante `ServerBanChecker`, leyendo `ServerBan` dentro de la
  misma transacción;
- crea `Membership` apoyándose también en el unique `(serverId, userId)`;
- incrementa `uses` y persiste `membership.added` en la misma transacción.

Responde **200** tanto para un ingreso nuevo como para uno idempotente:

```json
{
  "serverId": "uuid",
  "alreadyMember": false
}
```

Una invitación malformada, inexistente, revocada, expirada o sin usos responde
**404** con el detalle genérico `invitation is invalid or unavailable`. Esto
evita revelar por qué un código bearer dejó de estar disponible.

La operación debe ser idempotente para un usuario que ya pertenece al servidor.
Por decisión del equipo, si la Membership ya existe se devuelve
`alreadyMember: true` aunque posteriormente la invitación haya expirado, sido
revocada o agotado sus usos: no se concede acceso nuevo, no se incrementa
`uses` y no se genera otro evento. Un ban prevalece y responde **403**.

`PrismaServerBanChecker` consulta `ServerBan` con el cliente transaccional del
join (`InvitationsTransactionRepository.findBan`), nunca con una conexión
aparte. Un usuario baneado recibe **403** con cualquier invitación válida, no
obtiene Membership y no consume `uses`. Como el ban y el join son transacciones
`Serializable`, un ban concurrente con un join nunca deja al usuario adentro:
PostgreSQL aborta una de las dos y el retry vuelve a evaluar el estado. Si un
checker futuro requiere I/O remoto, esta integración deberá rediseñarse para no
mantener una transacción abierta mientras espera una llamada de red. El
callback puede ejecutarse varias veces: los efectos externos deben pasar por la
outbox.

La creación de Membership deja preparado el vínculo para integrar posteriormente
roles/permisos y el rol por defecto; esta US no asigna roles.

---

### Listar miembros de un servidor

```http
GET /servers/{serverId}/members?limit=50&cursor=<opaque>
```

Requiere el header temporal `X-User-Id` y está disponible para el owner y los
miembros autenticados del servidor. Una identidad ausente o inválida recibe
`401`, un usuario autenticado que no pertenece al servidor recibe `403` y un
servidor inexistente recibe `404`.

La respuesta contiene exclusivamente datos propiedad de Servers:

```json
{
  "data": [
    {
      "membershipId": "uuid",
      "userId": "uuid",
      "joinedAt": "2026-09-25T00:00:00.000Z"
    }
  ],
  "nextCursor": null
}
```

El owner aparece en el listado porque también posee una Membership; Web debe
excluir su `userId` del selector. No se incluyen nombres, avatares, email ni
otros perfiles, que pertenecen a Users.

`limit` es opcional, vale `50` por defecto y admite de `1` a `100`. La
paginación utiliza un cursor opaco y orden estable ascendente por `joinedAt` e
`id`; para continuar, el cliente debe reenviar sin interpretar el
`nextCursor` recibido. La última página y un servidor sin Memberships devuelven
`nextCursor: null`.

UUID, `limit`, cursor o query inválidos devuelven `400`; identidad ausente,
`401`; y otros métodos, `405` con `Allow: GET`. La lectura no modifica
Memberships ni ownership y no genera eventos de outbox. La creación de una
transferencia vuelve a validar que el destinatario continúe siendo miembro.

---

### Abandonar servidor

```http
DELETE /servers/{serverId}/members/me
```

No recibe body y requiere el header temporal `X-User-Id`. Devuelve siempre
`200` para un usuario que no sea owner:

```json
{ "serverId": "uuid", "leftNow": true }
```

`leftNow` es `false` si el usuario ya no tenía Membership. Ese caso no
modifica transferencias ni genera eventos. Si el servidor no existe devuelve
`404`; si el usuario sigue siendo owner devuelve `409` y debe transferir
ownership o eliminar el servidor. UUID, identidad y métodos inválidos usan el
manejo HTTP compartido (`400`, `401` y `405` con `Allow: DELETE`).

El abandono efectivo se ejecuta en una transacción PostgreSQL `Serializable`
con retries. La misma transacción elimina exclusivamente la Membership actual,
cancela con `resolvedAt` cualquier transferencia `PENDING` de ese usuario
como destinatario en ese servidor y agrega un único `membership.revoked` a
la outbox. No cambia `Server.ownerId`, el servidor, sus canales ni otras
membresías. Un fallo de outbox revierte todos esos cambios.

Después del commit, los endpoints de canales y el check interno consultan la
Membership actual y rechazan operaciones nuevas. La desconexión realtime no
está completa: Servers publica la outbox con los campos del payload tanto en
el envelope como en el nivel superior para compatibilidad, pero todavía deben
coordinarse las colas y el routing con Messaging. El consumidor actual
desconecta todas las sesiones del usuario y no limita la revocación al
`serverId` afectado. No se documenta esa desconexión como implementada.

---

### Baneos de un servidor

```http
POST   /servers/{serverId}/bans
GET    /servers/{serverId}/bans?limit=50&cursor=<opaque>
DELETE /servers/{serverId}/bans/{userId}
```

Los tres requieren el header temporal `X-User-Id`. La autorización se delega en
`BanPermissionChecker` (`canBan`, `canListBans`, `canRevoke`). Mientras no
existan roles, la implementación temporal `OwnerOnlyBanPermissionChecker` solo
autoriza al owner; sin permiso se responde **403**. Al integrar roles se
reemplaza por un checker basado en el permiso `BAN_MEMBERS` y la jerarquía:
`canBan` debe rechazar objetivos con rol igual o superior al del actor.

#### Banear

```json
{ "userId": "uuid", "reason": "spam" }
```

`reason` es opcional (string o `null`, hasta 512 caracteres); se recortan los
espacios y un texto vacío equivale a `null`. Campos desconocidos, `userId`
inválido o `reason` de otro tipo responden **400**.

Reglas, en este orden: servidor inexistente → **404**; sin permiso → **403**;
banearse a sí mismo → **400**; banear al owner → **409**. Estas dos últimas
invariantes se mantienen aunque existan roles.

En una única transacción `Serializable` con retries:

- crea el `ServerBan` (`@@unique([serverId, userId])`);
- cancela con `resolvedAt` la transferencia de ownership `PENDING` hacia el
  usuario, si existe;
- elimina su Membership, si existe;
- persiste `membership.revoked` con `reason: "BANNED"` solo si se eliminó una
  Membership. Banear a un no miembro impide que se una, sin generar eventos.

Responde **201** con el ban creado. Es idempotente: si el usuario ya estaba
baneado responde **200** con el ban existente, sin modificar nada ni generar
eventos. Dos POST concurrentes producen un único ban.

```json
{
  "id": "uuid",
  "serverId": "uuid",
  "userId": "uuid",
  "bannedBy": "uuid",
  "reason": "spam",
  "createdAt": "2026-09-30T00:00:00.000Z"
}
```

#### Listar baneos

Devuelve `{ "data": [Ban], "nextCursor": "string|null" }` ordenado por
`createdAt` e `id`, con `Cache-Control: private, no-store`. `limit` y `cursor`
siguen las mismas reglas que el listado de miembros (por defecto `50`, máximo
`100`, cursor opaco).

#### Revocar baneo

Elimina el `ServerBan` y responde **204**. Si el servidor no existe o el
usuario no está baneado responde **404**. El usuario puede volver a unirse con
una invitación válida, pero no se lo re-agrega automáticamente. No genera
eventos.

UUID inválidos usan **400**, identidad ausente **401** y otros métodos **405**
(`Allow: GET, POST` en la colección y `Allow: DELETE` en el ban).

---

### Listar servidores de la plataforma (staff)

```http
GET /staff/servers?q=<texto>&status=<active|suspended>&limit=50&cursor=<opaque>
Authorization: Bearer <access token con rol staff>
```

Solo para el staff de la plataforma. El Gateway exige el rol en `/staff/*`; el
servicio **no confía en headers inyectados** (`X-User-Role` se ignora): como
`discordia-users` (`get_current_staff_id`), verifica el access token de
`Authorization` (firma HS256 con `JWT_SECRET`, `type: "access"`, vencimiento),
la marca de revocación `password_revoked:{userId}` en Redis (`iat <= marca` es
revocado) y el claim `rol === "staff"`. Token ausente, inválido, vencido o
revocado: **401**. Rol distinto de staff: **403**. Ambos antes de validar la
query o el body. Lo mismo aplica a todos los endpoints `/staff/servers/*`.

```json
{
  "data": [
    {
      "id": "uuid",
      "name": "Mi servidor",
      "iconUrl": null,
      "ownerId": "uuid",
      "memberCount": 12,
      "createdAt": "2026-10-01T00:00:00.000Z",
      "status": "suspended",
      "suspension": {
        "id": "uuid",
        "reason": "Denuncia por spam",
        "suspendedBy": "uuid-staff",
        "suspendedAt": "2026-10-16T12:00:00.000Z",
        "reactivatedBy": null,
        "reactivatedAt": null
      }
    }
  ],
  "nextCursor": null
}
```

- `memberCount` es la cantidad de Memberships (incluye al owner). Se calcula
  en la misma consulta del listado, sin una query por servidor, igual que la
  suspensión vigente.
- `status` es `active` o `suspended`. `suspension` es la suspensión abierta,
  o `null` si el servidor está activo.
- `status` (query, opcional) filtra por estado vigente.
- `q` es opcional: filtra por nombre que contenga el texto, sin distinguir
  mayúsculas. Se recortan espacios y un valor vacío equivale a no filtrar.
  `%`, `_` y `\` se buscan literalmente. Máximo 100 caracteres.
- Orden estable descendente por `createdAt` e `id` (más nuevos primero).
  `limit` vale `50` por defecto y admite de `1` a `100`. El cursor es opaco y
  debe reenviarse con los mismos filtros.

### Suspender, reactivar e historial (staff)

Ver [Suspensión de servidor](#suspensión-de-servidor).

### Transferir ownership

```http
POST /servers/{serverId}/ownership-transfers
GET /ownership-transfers/me
POST /servers/{serverId}/ownership-transfers/{transferId}/accept
POST /servers/{serverId}/ownership-transfers/{transferId}/reject
POST /servers/{serverId}/ownership-transfers/{transferId}/cancel
```

Solo el owner actual puede crear una solicitud hacia otro miembro del servidor.
La creación devuelve `201` con una transferencia `PENDING` y no cambia
`Server.ownerId`. Repetirla para el mismo destinatario devuelve `200` con la
solicitud existente; otra solicitud mientras haya una pendiente devuelve
`409`. La restricción parcial de PostgreSQL garantiza como máximo una
transferencia `PENDING` por servidor incluso ante concurrencia.

`GET /ownership-transfers/me` devuelve las solicitudes pendientes donde el
usuario actual sea emisor o destinatario. El destinatario puede aceptar o
rechazar; el owner que la inició puede cancelarla mientras siga siendo el
owner actual. Aceptar cambia `Server.ownerId`, marca la transferencia como
`ACCEPTED` y persiste `ownership.transferred` en una sola transacción
`Serializable`. El owner anterior conserva su Membership. Rechazar o cancelar
solo resuelve la transferencia y no cambia el ownership ni genera ese evento.

Aceptar, rechazar y cancelar son idempotentes al repetir la misma resolución
autorizada. Intentar resolver una transferencia ya resuelta con un resultado
distinto devuelve `409`. La aceptación también devuelve `409` si el
destinatario dejó de ser miembro o si cambió el owner. UUID, identidad, body y
método inválidos usan Problem Details y los códigos documentados en OpenAPI.

Las resoluciones concurrentes se serializan: una sola transición puede
confirmarse y los retries observan el estado ganador.

## Endpoint interno de membresía

Endpoint implementado para la integración con Messaging:

```http
GET /internal/channels/{channelId}/membership?userId={userId}
```

Respuesta permitida:

```json
{
  "allowed": true,
  "serverId": "11111111-1111-4111-8111-111111111111"
}
```

Devuelve `200` con `allowed: true` si el usuario es propietario o miembro del
servidor al que pertenece el canal. Para usuarios ajenos devuelve `200` con
`allowed: false`. Si el servidor está **suspendido** también devuelve `200` con
`allowed: false`, aun para miembros y owner: se mantiene `200` (y no `403` u otro
código) porque Messaging y Voice solo interpretan `200`/`403` como decisión de
acceso y cualquier otro código lo tratan como falla del servicio. En ambos casos incluye `serverId`, el servidor al que pertenece
el canal: Messaging lo agrega a sus eventos de mensajes y lo trata como opcional,
así que el campo es aditivo. Consulta la membresía actual sin caché, con
`Cache-Control: private, no-store`. Comparte la regla de acceso de las consultas
públicas de canales. Aplica a `TEXT` y `VOICE`; no comprueba permisos de envío de
mensajes ni garantiza acceso futuro después de una baja o eliminación.

`channelId` y `userId` deben ser UUID. `userId` debe aparecer exactamente una vez;
no se aceptan parámetros adicionales. No requiere cuerpo ni `X-User-Id`: el
usuario consultado se toma exclusivamente de la query.

Errores mediante las abstracciones HTTP compartidas y Problem Details:

- `400`: identificadores o query inválidos.
- `404`: canal o servidor inexistente.
- `405`: método distinto de GET, con `Allow: GET`.
- `500`: error interno, sin exponer detalles de persistencia.

Messaging debe habilitar el acceso únicamente ante `200` con `allowed: true`.
Un timeout o error no equivale a una autorización.

**Autenticación pendiente:** todavía no se autentica al servicio llamante. El
prefijo `/internal` no impone aislamiento por sí solo. Este endpoint debe
restringirse mediante la red interna y excluirse del Gateway público; antes de
exponerlo fuera de ese entorno debe acordarse autenticación entre servicios.
Messaging debe obtener `userId` de su identidad verificada, nunca del usuario
arbitrario enviado por el cliente. El contrato debe coordinarse y versionarse
en `discordia-docs` con los consumidores.

La llamada es síncrona porque se necesita una respuesta inmediata antes de habilitar la conexión realtime.

## Eventos de dominio iniciales

Las operaciones de negocio persisten estos eventos en `OutboxEvent`. El relay
los publica en RabbitMQ con confirmación, reintentos y entrega al menos una vez.
Los contratos deberán pinnearse en `discordia-docs` antes de que otro servicio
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

### `membership.revoked`

Se persiste una sola vez por abandono efectivo (`reason: "LEFT"`) o por un ban
que elimina una Membership (`reason: "BANNED"`). No se genera cuando
`leftNow=false`, al repetir un ban existente, al banear a un no miembro ni al
cancelar la transferencia por sí sola. Los consumidores deben tolerar valores
nuevos de `reason`.

```json
{
  "eventId": "uuid",
  "type": "membership.revoked",
  "occurredAt": "2026-09-25T00:00:00.000Z",
  "payload": {
    "membershipId": "uuid",
    "serverId": "uuid",
    "userId": "uuid",
    "revokedAt": "2026-09-25T00:00:00.000Z",
    "reason": "LEFT | BANNED"
  }
}
```

### `ownership.transferred`

Se persiste solamente cuando una aceptación cambia efectivamente el owner. Un
retry sobre una transferencia ya `ACCEPTED` no genera otro evento.

```json
{
  "eventId": "uuid",
  "type": "ownership.transferred",
  "occurredAt": "2026-09-25T00:00:00.000Z",
  "payload": {
    "transferId": "uuid",
    "serverId": "uuid",
    "previousOwnerId": "uuid",
    "newOwnerId": "uuid",
    "transferredAt": "2026-09-25T00:00:00.000Z"
  }
}
```

### `invitation.created`

```json
{
  "eventId": "uuid",
  "type": "invitation.created",
  "occurredAt": "2026-09-16T12:00:00.000Z",
  "payload": {
    "invitationId": "uuid",
    "serverId": "uuid",
    "createdBy": "uuid",
    "expiresAt": "2026-09-20T20:00:00.000Z",
    "maxUses": 10,
    "createdAt": "2026-09-16T12:00:00.000Z"
  }
}
```

### `invitation.revoked`

```json
{
  "eventId": "uuid",
  "type": "invitation.revoked",
  "occurredAt": "2026-09-16T13:00:00.000Z",
  "payload": {
    "invitationId": "uuid",
    "serverId": "uuid",
    "revokedBy": "uuid",
    "revokedAt": "2026-09-16T13:00:00.000Z"
  }
}
```

Estos contratos de invitaciones son preliminares, todavía no suponen
consumidores externos y deberán pinnearse en `discordia-docs`. Deliberadamente
no contienen `code`, porque es un secreto bearer.

La columna `OutboxEvent.id` corresponde a `eventId`. `occurredAt` conserva el
momento del evento de dominio y `createdAt` registra cuándo se insertó la fila
en la outbox. Los timestamps incluidos en el payload se serializan como strings
ISO 8601.

## Consistencia e idempotencia

- joins duplicados no deben crear memberships duplicadas;
- el límite de usos de una invitación debe actualizarse atómicamente;
- los eventos se persisten mediante Transactional Outbox y se publican desde
  el worker iniciado por el servicio, con confirmación de RabbitMQ y reintentos;
- los consumidores deben tolerar duplicados y eventos fuera de orden.

# Eliminación de servidor

`DELETE /servers/{serverId}` requiere `X-User-Id` del owner y JSON
`{ "confirmationName": "Nombre exacto del servidor" }`. El nombre distingue
mayúsculas y espacios; no se normaliza. Sin confirmación válida no se elimina.

Respuesta `204` sin cuerpo. Errores: `400` para UUID/cuerpo/nombre incorrectos,
`401` sin identidad válida, `403` para no owners, `404` si ya no existe y `405`
para otros métodos. La identidad sigue siendo el contrato temporal de desarrollo.

Una transacción `Serializable` valida el servidor, elimina sus canales y categorías, elimina
el servidor con cascada de membresías/invitaciones y agrega `server.deleted`
y un `channel.deleted` por cada canal capturado antes del borrado
a la outbox. Si falla cualquier paso, todos los cambios se revierten. Los conflictos
de escritura (`P2034` o `TransactionWriteConflict` del adaptador) reintentan
la operación completa hasta ocho veces en total.
El evento contiene `serverId`, `deletedBy` y `deletedAt` (ISO), además de su ID
y fecha de ocurrencia. Los demás servidores no se modifican.

Mensajes y roles no están modelados en este repositorio. El publicador envía los
eventos al exchange topic durable `discordia.servers` (configurable mediante
`RABBITMQ_SERVERS_EXCHANGE`) usando el tipo como routing key. Espera publisher
confirms, usa mensajes persistentes y exige ruteo a una cola (`mandatory`).
Sin una cola suscripta, o ante error, reintenta con el mismo `eventId` y backoff
de hasta cinco minutos; `publishedAt` solo se escribe después de la confirmación.
La entrega es al menos una vez y puede ocurrir fuera de orden.

`channel.deleted` contiene `{ serverId, channelId, deletedBy, deletedAt }`.
En el JSON de RabbitMQ los campos se incluyen tanto en `payload` como en la raíz,
compatibles con los consumidores existentes de Messaging. El envelope conserva
`eventId`, `type` y `occurredAt` (ISO 8601).

El borrado local y el registro/publicación del evento no demuestran limpieza
remota: el consumidor actual de Messaging solo marca el canal como eliminado.
La eliminación física de mensajes, índices y reacciones requiere cambios allí.
Por eso CA 1 completo queda pendiente de verificar esa limpieza remota.
El endpoint puede ser usado por Web y Mobile; este workspace solo contiene Web.

# Suspensión de servidor

El staff de la plataforma puede suspender un servidor para bloquear su actividad
mientras se investiga una denuncia, **sin borrar nada**: membresías, canales,
categorías, invitaciones, baneos, transferencias pendientes y mensajes quedan
intactos. Al reactivarlo, los miembros recuperan el acceso con las mismas filas.

## Modelo

- `Server.suspendedAt` (nullable): estado vigente. No nulo = suspendido. Es lo
  único que leen los chequeos de acceso.
- `ServerSuspension`: historial (`reason`, `suspendedBy`, `suspendedAt`,
  `reactivatedBy`, `reactivatedAt`). Un índice único parcial
  (`WHERE "reactivatedAt" IS NULL`) garantiza a lo sumo una suspensión abierta
  por servidor. Ambos se escriben en la misma transacción `Serializable`.

## Endpoints (solo staff, `Authorization: Bearer`)

```http
POST /staff/servers/{serverId}/suspend
Content-Type: application/json

{ "reason": "Denuncia por spam" }
```

`reason` es obligatorio (se recortan espacios; vacío o más de 512 caracteres
es **400**; campos extra son **400**). Responde **200** con el `StaffServer`
(`status: "suspended"`, `suspension` con el motivo). **404** si no existe,
**409** `server is already suspended` si ya estaba suspendido.

```http
POST /staff/servers/{serverId}/reactivate
```

Sin body. Responde **200** con `status: "active"` y `suspension: null`. **404**
si no existe, **409** `server is not suspended` si no estaba suspendido.

```http
GET /staff/servers/{serverId}/suspensions
```

Historial completo, la más reciente primero: `{ "data": [StaffServerSuspension] }`.

## Efecto sobre los miembros

Mientras `suspendedAt` no es nulo, toda operación de un miembro **o del owner**
sobre el servidor responde **403** `server is suspended`: lecturas (canales,
categorías, miembros, baneos, preview de invitación), escrituras (canales,
categorías, invitaciones, baneos, borrar el servidor), abandonarlo, unirse por
invitación y crear/aceptar/rechazar/cancelar transferencias de ownership. Las
transferencias `PENDING` **siguen pendientes** y se pueden retomar al reactivar.

El chequeo se hace **después** de los de existencia y permisos: alguien ajeno al
servidor sigue recibiendo su error habitual (`404`/`403`) y no se entera de la
suspensión. La regla vive en `src/modules/servers/server-suspension.ts`.

- `GET /servers/me` lo sigue listando con `status: "suspended"`.
- `GET /internal/channels/{channelId}/membership` → `200 { allowed: false }`.
- `GET /servers/{serverId}/realtime` → **403** y los callbacks de RabbitMQ niegan.
- Otros servidores del mismo usuario no se ven afectados.

## Eventos

Se publican por la outbox en `discordia.servers` (routing key = tipo), con los
campos también en la raíz como el resto de los eventos.

`server.suspended`:

```json
{
  "serverId": "uuid",
  "suspensionId": "uuid",
  "suspendedBy": "uuid-staff",
  "suspendedAt": "2026-10-16T12:00:00.000Z",
  "reason": "Denuncia por spam",
  "channelIds": ["uuid-canal-1", "uuid-canal-2"]
}
```

`channelIds` viaja porque Messaging no tiene la relación canal → servidor (igual
que con `channel.deleted`). Voice usa `serverId` y cierra las salas del servidor.

`server.reactivated`:

```json
{
  "serverId": "uuid",
  "suspensionId": "uuid",
  "reactivatedBy": "uuid-staff",
  "reactivatedAt": "2026-10-16T13:00:00.000Z"
}
```

Ambos están en el set de avisos de tiempo real: antes de publicarlos se cierran
las suscripciones STOMP del servidor que ya no están autorizadas (todas, si está
suspendido) y los clientes reciben `server.order.updated` para volver a pedir el
estado por REST.

Como los eventos se publican con `mandatory: true`, necesitan al menos una cola
suscripta (Messaging, Voice o Notifications); si no hay ninguna quedan
pendientes y se reintentan.
