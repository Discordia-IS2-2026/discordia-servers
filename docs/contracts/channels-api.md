# Contrato inicial — canales

- Servicio: `discordia-servers`
- Stack: Node.js + TypeScript + PostgreSQL
- Auth actual: mock temporal
- Auth futura: identidad validada por API Gateway

## Identificadores

Los IDs se representan como `uuid` serializados como string.

Mientras `discordia-users` no esté integrado, el usuario autenticado puede identificarse temporalmente mediante:

```http
X-User-Id: <uuid>
```

La lectura de esta identidad está encapsulada para poder reemplazarla posteriormente por la identidad proveniente del Gateway/JWT.

## Endpoints implementados

### Categorías y agrupación

`POST /servers/{serverId}/categories` recibe `{ "name": "Estudio" }` y devuelve
`201` con `{ id, serverId, name, position, createdAt }`. Solo el propietario
puede crear categorías. El nombre se recorta, admite de 1 a 100 caracteres y
debe ser único por servidor (comparación sensible a mayúsculas). Se agrega al
final; no acepta campos adicionales. Nombres inválidos devuelven `400` y
duplicados `409`, sin cambios. La creación usa una transacción Prisma
`Serializable` para mantener nombres y posiciones consistentes. Los conflictos
de escritura (`P2034` o `TransactionWriteConflict` del adaptador) reintentan toda
la operación hasta ocho intentos, con espera incremental.

`GET /servers/{serverId}/categories` devuelve un array con el mismo DTO,
ordenado por posición e ID, incluyendo categorías vacías. Propietario y miembros
pueden consultarlo. Sin categorías devuelve `[]`. Requiere `X-User-Id` y usa
`Cache-Control: private, no-store`.

Los errores usan Problem Details: `400` para datos inválidos, `401` para
identidad inválida, `403` para acceso no permitido, `404` para servidor
inexistente, `405` con `Allow: GET, POST` y `500` para errores internos.
En POST también aplican `413` y `415`.

Para mover un canal existente se utiliza el PATCH de canales:

```json
{ "categoryId": "uuid-de-la-categoria" }
```

La categoría debe existir en el mismo servidor. El propietario puede combinar
el movimiento con cambios de nombre y tema en la misma petición. El canal se
agrega al final del destino y se cierran las posiciones del origen. Si el nombre
final ya existe en destino, devuelve `409` y revierte toda la operación. Una
categoría ajena o inexistente devuelve `400`. Repetir la categoría actual no
cambia la posición. Se conserva el ID y tipo del canal. Enviar
`{ "categoryId": null }` lo devuelve al grupo sin categoría. Omitir el campo
conserva la categoría actual. No se admite `position` en el PATCH.

El cliente combina ambos listados: muestra primero los canales con
`categoryId: null` en la sección general y luego las categorías según su
`position`, agrupando los canales por `categoryId` y ordenándolos por su
`position`. La sección general no es una categoría persistida. Los movimientos
quedan disponibles para todos los miembros en la próxima consulta; no se
implementan notificaciones en tiempo real ni pantallas web/mobile aquí.

### Consultar canales

- `GET /servers/{serverId}/channels`: devuelve `200` con un array de canales
  de texto y voz. Sin canales devuelve `[]`. Ordena por `categoryId` (sin
  categoría primero), luego por `position` y por `id` para desempatar.

La consulta requiere `X-User-Id`. El propietario y los miembros actuales
del servidor pueden consultar todos sus canales. Solo el propietario puede
crearlos. Este listado mantiene la regla de pertenencia y no filtra por roles.
El endpoint interno check-membership sí calcula permisos reales desde roles:
allowed exige VIEW_CHANNEL. Miembros sin roles heredan Server.defaultPermissions;
sin Membership y sin ser owner se recibe permissions=[] y allowed=false.
Check-membership aplica después overrides por Role+Channel:
para cada permiso gana la primera regla explícita del rol de mayor position;
INHERIT continúa con roles inferiores y sin regla se conserva la base.
Esto reemplaza ALLOW-siempre-gana. Owner y
ADMINISTRATOR mediante rol asignado hacen bypass. Defaults nunca otorgan
autoridad administrativa. No hay overrides por categoría o usuario.
MANAGE_ROLES y CREATE_INVITES son exclusivamente capacidades de servidor: no
admiten overrides. MANAGE_ROLES no autoriza administrar permisos de canales ni
da bypass; el bypass sigue siendo exclusivo de owner y ADMINISTRATOR por roles.

GET/PUT/DELETE `/servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}`
permiten consultar, reemplazar y resetear esos overrides con autoridad owner o
ADMINISTRATOR base. El PUT recibe `{ allow: [...], deny: [...] }`, con arrays
del catálogo, sin intersección y duplicados normalizados. Ausencia es INHERIT;
TEXT admite VIEW_CHANNEL/SEND_MESSAGES/MENTION_ROLES/MENTION_EVERYONE/PIN_MESSAGES/MANAGE_MESSAGES; VOICE
admite VIEW_CHANNEL/CONNECT_VOICE/SEND_MESSAGES/MENTION_ROLES/MENTION_EVERYONE (el chat
de texto del canal de voz, como en Discord; fijar y gestionar mensajes son solo de TEXT). ADMINISTRATOR se rechaza en todos los
overrides y en Server.defaultPermissions. Incompatibles nuevos: 400 Problem
Details, sin conversión. Role.permissions conserva todo el catálogo.
no se crean filas al crear canales. Ver [servers-api.md](servers-api.md#channel-permissions-por-rol).

`GET /servers/{serverId}/channels/{channelId}/permissions` lista todos los roles
con allow/deny/configured, nombre y posición, channelType y availablePermissions.
Solo owner o administrador por rol de Membership real; orden position DESC/id
ASC. No escribe datos ni expone el tipo redundante de la tabla por cada rol.
La migración histórica elimina ADMINISTRATOR, conserva menciones en TEXT y las
quita en VOICE; convierte SEND_MESSAGES/CONNECT_VOICE solo si el compatible no
existe en ninguna lista. FK compuesta con tipo y CHECKs protegen SQL directo.
Un canal creado queda disponible en la siguiente consulta, sin suscripción
ni actualización automática. Las respuestas usan `Cache-Control: private, no-store`.

Errores: `400` para UUID inválido, `401` para identidad ausente o inválida,
`403` para un usuario ajeno al servidor, `404` para servidor inexistente
y `500` para error interno.

La consulta puede utilizarse desde Swagger (`/docs`). El CA 1 queda cubierto
en la API; el repositorio web aún no tiene una interfaz implementada.

### Hilos

Los hilos son canales con `type: "THREAD"`. No aparecen en
`GET /servers/{serverId}/channels`; se consultan desde su canal padre y
reutilizan los mensajes de Messaging con el UUID del hilo como `channelId`.
Cada hilo guarda `parentChannelId`, `ownerId`, `archived`, `archivedAt`, el
`sourceMessageId` opcional del mensaje que lo originó y su estado de resuelto
(`resolved`, `resolvedAt`, `acceptedMessageId`).

- `GET /servers/{serverId}/channels/{channelId}/threads?includeArchived=true|false`
  devuelve `200` con los hilos del canal padre, ordenados por creación
  descendente. Requiere VIEW_CHANNEL efectivo sobre el padre. `includeArchived`
  es `false` por defecto; el canal padre debe ser `TEXT`.
- `POST /servers/{serverId}/channels/{channelId}/threads` recibe
  `{ "name": "...", "sourceMessageId": "uuid opcional" }` y devuelve `201` con
  el hilo. Requiere VIEW_CHANNEL y SEND_MESSAGES sobre el padre; el creador
  queda como `ownerId`.
- `GET /servers/{serverId}/threads/{threadId}` devuelve el hilo con
  `effectivePermissions`.
- `PATCH /servers/{serverId}/threads/{threadId}` permite `{ "name" }` y
  `{ "archived": true|false }`. Solo el owner del hilo (quien lo inició, desde
  cualquier mensaje del canal); ni el owner del servidor ni un ADMINISTRATOR
  pueden renombrarlo o archivarlo por él (`403`). Archivar registra `archivedAt`; desarchivar
  lo limpia. Cambiar el nombre agrega una entrada a `renames`
  (`{ id, actorId, name, createdAt }`), que los clientes muestran como aviso del
  sistema dentro del hilo.
- El mismo `PATCH` marca el hilo como resuelto, como en Stack Overflow (también
  solo su owner): `{ "resolved": true }` lo resuelve sin destacar respuesta,
  `{ "acceptedMessageId": "uuid" }` destaca el mensaje que lo resolvió y lo deja
  resuelto, `{ "acceptedMessageId": null }` quita el destacado y
  `{ "resolved": false }` lo reabre y quita la respuesta. El hilo expone
  `resolved`, `resolvedAt` y `acceptedMessageId`; Messaging no se consulta, así
  que los clientes resaltan el mensaje si lo encuentran en el hilo.
  Resolver, destacar una respuesta nueva y reabrir agregan una entrada a
  `resolutionEvents` (`{ id, actorId, kind, messageId, createdAt }`, con `kind`
  `RESOLVED`, `ANSWER_ACCEPTED` o `REOPENED`), que los clientes muestran como
  aviso del sistema dentro del hilo; quitar el destacado no deja aviso.
- `DELETE /servers/{serverId}/threads/{threadId}` devuelve `204`, emite
  `channel.deleted` para el hilo y elimina el registro en cascada.

Crear, editar y eliminar un hilo publica `server.order.updated` a los clientes
del servidor: recargan los hilos del canal y muestran el aviso "X inició un
hilo" en el canal padre.

Los permisos se heredan del canal padre (defaults, roles y overrides). En un
hilo archivado `SEND_MESSAGES` solo se concede al owner del hilo o a un
administrador; el resto queda en solo lectura. Los errores siguen Problem
Details: `400`, `401`, `403`, `404`, `405`, `413`, `415` y `500` según el caso.

### Eliminar canal

`DELETE /servers/{serverId}/channels/{channelId}`

Requiere `X-User-Id`, `Content-Type: application/json` y el cuerpo
`{ "confirm": true }`. Sin confirmación explícita válida devuelve `400` y no
elimina nada. No admite campos adicionales. La interfaz que invoque esta API
debe solicitar confirmación antes de enviar la petición; aún no hay frontend.

Solo el propietario puede eliminar canales mientras no existan roles:
otros usuarios reciben `403`, y una identidad ausente o inválida recibe `401`.
Un servidor o canal inexistente (o de otro servidor) devuelve `404`.
También aplican `413`, `415` y `500`.

Devuelve `204` sin cuerpo. El borrado es físico y reordena las posiciones
posteriores del mismo servidor y categoría en una transacción `Serializable`
con reintentos ante conflictos. La misma transacción registra `channel.deleted`
en la outbox con `{ serverId, channelId, deletedBy, deletedAt }`. Si falla la
outbox, se revierten tanto el borrado como las posiciones. Repetir el borrado
devuelve `404` y no crea otro evento.

El worker publica el evento al exchange topic durable `discordia.servers`,
configurable por `RABBITMQ_SERVERS_EXCHANGE`, con routing key `channel.deleted`.
Espera confirmación del broker y reintenta ante errores o ausencia de colas
suscriptas. El JSON incluye `channelId` tanto en la raíz como en `payload`,
compatible con Messaging. Se conserva el mismo `eventId` en cada reintento.

**Alcance pendiente del CA 1:** `204` confirma el borrado local y el registro
del evento; no confirma limpieza remota. El consumidor actual de Messaging
marca el canal como eliminado, pero conserva el historial. El borrado físico
de mensajes, índices y reacciones debe completarse en ese servicio.

### Editar canal

`PATCH /servers/{serverId}/channels/{channelId}`

Requiere `X-User-Id` y `Content-Type: application/json`. Puede editar el owner
o un miembro real con `ADMINISTRATOR` concedido por un rol asignado. Defaults,
overrides de canal y `MANAGE_ROLES` por sí solos no conceden esta autoridad. Los
demás usuarios reciben `403`; no se confía en permisos enviados en el cuerpo.

```json
{ "name": "anuncios", "topic": "Novedades del servidor" }
```

- Se requiere al menos uno de los campos; no se aceptan campos adicionales.
- `name`: entre 1 y 100 caracteres después de quitar espacios externos.
- `topic`: texto de hasta 1024 caracteres o `null`. `null` o `""` permiten quitar el tema.
- `categoryId`: UUID de una categoría del servidor o `null` para quitarla.
- Los campos omitidos se conservan. Mover de categoría recalcula la posición;
  el tipo no puede modificarse.
- El nombre conserva la regla de unicidad por servidor y categoría.
- Se responde `200` con el canal actualizado, incluido `topic`.
- `400`: datos o UUID inválidos; `401`: identidad ausente o inválida;
  `403`: usuario sin permiso; `404`: servidor o canal inexistente en ese servidor;
  `409`: nombre duplicado. También aplican `405`, `413`, `415` y `500`.

La actualización se persiste en el canal compartido, dentro de una transacción
`Serializable` con los mismos reintentos usados para crear canales. No hay frontend
ni difusión en tiempo real implementados en este servicio.

La migración `20260916000000_channel_topic` agrega el tema opcional sin modificar
los canales existentes. Aplicar con `npx prisma migrate deploy --config prisma7.config.ts`
y regenerar el cliente con `npx prisma generate --config prisma7.config.ts`.

### Crear canal

```http
POST /servers/{serverId}/channels
```

Requiere el header:

```http
Content-Type: application/json
```

Request inicial:

```json
{
  "name": "general",
  "type": "TEXT",
  "categoryId": null,
  "position": 0
}
```

Campos:

- `name`: obligatorio; debe contener entre 1 y 100 caracteres luego de quitar los espacios externos;
- `type`: obligatorio; admite `TEXT` o `VOICE`;
- `categoryId`: opcional; debe identificar una categoría del mismo servidor. El valor `null` crea un canal sin categoría;
- `position`: opcional; debe ser un entero no negativo. Si se omite, el canal se agrega al final de su grupo.

No se aceptan campos adicionales. El cuerpo de la solicitud admite hasta 16 KiB.

Comportamiento:

- valida la identidad temporal del usuario;
- valida que el servidor exista;
- permite la operación únicamente al owner del servidor;
- valida que la categoría pertenezca al mismo servidor;
- rechaza nombres duplicados dentro del mismo servidor y categoría;
- crea el canal en la posición solicitada o al final del grupo;
- desplaza una posición los canales posteriores cuando corresponde.

Los canales sin categoría forman un grupo propio. La comparación de nombres distingue mayúsculas y minúsculas, por lo que `General` y `general` son nombres diferentes. Los espacios externos se eliminan antes de comparar y guardar el nombre.

La creación y el desplazamiento de posiciones se ejecutan dentro de una transacción. Las creaciones del mismo servidor se serializan para evitar posiciones o nombres duplicados ante solicitudes concurrentes.

Respuesta exitosa:

```http
HTTP/1.1 201 Created
```

```json
{
  "id": "44444444-4444-4444-8444-444444444444",
  "serverId": "11111111-1111-4111-8111-111111111111",
  "name": "general",
  "type": "TEXT",
  "categoryId": null,
  "position": 0,
  "createdAt": "2026-09-15T00:00:00.000Z"
}
```

Errores:

- `400 Bad Request`: JSON, campos, UUID o posición inválidos; categoría inexistente o perteneciente a otro servidor;
- `401 Unauthorized`: falta `X-User-Id` o no contiene un UUID válido;
- `403 Forbidden`: el usuario no es el owner del servidor;
- `404 Not Found`: el servidor no existe;
- `405 Method Not Allowed`: se utiliza un método distinto de `POST`;
- `409 Conflict`: ya existe un canal con el mismo nombre en el grupo, una referencia cambió durante la operación o no quedan posiciones disponibles;
- `413 Payload Too Large`: el cuerpo supera los 16 KiB;
- `415 Unsupported Media Type`: el contenido no utiliza `application/json`;
- `500 Internal Server Error`: ocurre un error interno no controlado.

Todos los errores tienen el siguiente formato:

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "mensaje descriptivo seguro",
  "instance": "/servers/uuid/channels"
}
```

El `Content-Type` es `application/problem+json`. Los errores internos devuelven
un detalle genérico; la causa real queda únicamente en los logs del servicio.

## Reglas de nombres y categorías

- el nombre debe ser único dentro de la combinación de servidor y categoría;
- la unicidad aplica entre canales `TEXT` y `VOICE`;
- los canales sin categoría comparten su propio espacio de nombres;
- el mismo nombre puede utilizarse en otra categoría o en otro servidor;
- una categoría puede contener canales de texto y de voz.

## Consistencia y concurrencia

Los overrides tienen versión por canal y guardado atómico mediante
`PUT /servers/{serverId}/channels/{channelId}/permissions/batch`.
Ver [contrato, no-op, reset y conflictos optimistas](channel-permissions-batch.md)
y [ADR-0005](../adr/ADR-0005-channel-permissions-version.md).

- un nombre duplicado no debe crear un canal ni modificar posiciones;
- insertar un canal en una posición debe desplazar únicamente los canales del mismo servidor y categoría;
- una operación fallida debe revertir todos sus cambios;
- las solicitudes concurrentes con el mismo nombre deben crear como máximo un canal;
- las posiciones de un grupo deben permanecer consecutivas después de crear un canal.

## Documentación interactiva

El contrato OpenAPI puede consultarse en:

```http
GET /openapi.json
```

Swagger UI está disponible en:

```http
GET /docs
```

La guía para ejecutar y utilizar Swagger se encuentra en `docs/swagger.md`.
