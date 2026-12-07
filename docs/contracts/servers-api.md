# Contrato inicial — discordia-servers

La consulta de métricas de actividad se define en
[server-activity-metrics.md](./server-activity-metrics.md).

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
  "iconUrl": "http://localhost:9000/discordia-media/server_icon/uuid.png"
}
```

Requiere `Content-Type: application/json` y el header temporal `X-User-Id`.
El nombre debe contener entre 1 y 100 caracteres luego de quitar los espacios
externos. El máximo de 100 es una decisión del equipo para US 6; no estaba
definido numéricamente en el enunciado original. No se aceptan campos
desconocidos.

`iconUrl` es opcional y admite `null` o una URL de nuestro almacenamiento de
media: tiene que empezar con `MEDIA_PUBLIC_BASE_URL` seguido de `/` (la base de
las URLs públicas de `discordia-media`, su `STORAGE_PUBLIC_BASE_URL`). La
comparación se hace con la URL normalizada, así que `..`, otro host u otro
puerto no la evaden. Cualquier otra URL → **400**
`iconUrl must be a URL from the Discordia media service (<base>/...)`.

Además, la key tiene que ser del purpose del ícono, tal como la arma media:
`<base>/server_icon/<uuid4>.<jpeg|png|webp>`. Media solo firma ese purpose para JPEG,
PNG o WebP de hasta 5 MB, así que la key garantiza el tipo y el tamaño en el servidor,
sin depender del cliente. Un archivo de otro purpose (`attachment`, `avatar`, `emoji`
o `server_banner`) → **400**
`iconUrl tiene que ser una imagen subida a media con el propósito "server_icon" (JPEG, PNG o WebP de hasta 5 MB): <base>/server_icon/<id>.<jpeg|png|webp>`.

`template` es opcional y elige la estructura inicial de categorías y canales.
Valores: `custom` (por defecto), `gaming`, `friends`, `study`, `school`.
Cualquier otro valor (incluido `null`) → **400**
`template must be one of: custom, gaming, friends, study, school`.

Comportamiento:

- crea el servidor;
- agrega al creador como miembro;
- lo asigna como owner;
- crea las categorías y canales de la plantilla elegida;
- persiste `server.created` y `membership.added` en la outbox.

La operación completa, incluida la outbox, es atómica.

Con `custom` (o sin `template`) los canales iniciales, ambos sin categoría, son:

- `general`, de tipo `TEXT`, en la posición 0;
- `general-voice`, de tipo `VOICE`, en la posición 1.

Las demás plantillas no crean canales sueltos: crean categorías (posiciones
0..n en el servidor) y dentro de cada una sus canales (posiciones 0..n dentro de
la categoría), igual que la creación manual. El catálogo está en
`src/modules/servers/servers.templates.ts`:

| `template` | Categoría → canales                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gaming`   | Información → `bienvenida-y-reglas`, `anuncios` · Canales de texto → `general`, `clips-y-destacados` · Canales de voz → Sala de espera, Partida                                       |
| `friends`  | Canales de texto → `general`, `juegos`, `música` · Canales de voz → Sala de estar, Streaming                                                                                          |
| `study`    | Información → `bienvenida-y-reglas`, `notas-y-recursos` · Canales de texto → `general`, `ayuda-con-tareas`, `lluvia-de-ideas` · Canales de voz → Sala de estudio 1, Sala de estudio 2 |
| `school`   | Información → `bienvenida-y-reglas`, `anuncios`, `recursos` · Canales de texto → `general`, `eventos`, `fuera-de-tema` · Canales de voz → Salón, Sala de reuniones                    |

Las categorías y canales de la plantilla no generan eventos propios (como los
dos canales por defecto de siempre): la outbox recibe solo `server.created` y
`membership.added`.

### `GET /servers/templates`

Devuelve el catálogo de plantillas, en el orden en que se muestran (`custom`
primero). Es fijo: no lee la base ni depende del usuario, pero exige identidad
como el resto de `/servers` (sin `X-User-Id` → **401**; otro método → **405**).

```json
{
  "data": [
    {
      "id": "study",
      "title": "Grupo de estudio",
      "emoji": "🍎",
      "description": "Reglas y recursos, canales para tareas e ideas y dos salas de estudio.",
      "uncategorized": [],
      "categories": [
        {
          "name": "Información",
          "channels": [
            { "name": "bienvenida-y-reglas", "type": "TEXT" },
            { "name": "notas-y-recursos", "type": "TEXT" }
          ]
        }
      ]
    }
  ]
}
```

Es la misma fuente que usa `POST /servers`: lo que devuelve este endpoint es
exactamente lo que se crea.

Responde **201** con un DTO independiente de Prisma:

```json
{
  "id": "uuid",
  "name": "Mi servidor",
  "iconUrl": "http://localhost:9000/discordia-media/server_icon/uuid.png",
  "bannerUrl": null,
  "ownerId": "uuid",
  "createdAt": "2026-09-15T12:00:00.000Z",
  "updatedAt": "2026-09-15T12:00:00.000Z"
}
```

Si se omite el ícono, `iconUrl` se devuelve como `null`. Al crear no se acepta
`bannerUrl`: un servidor nuevo nace sin banner (`null`) y se edita con
[Editar servidor](#editar-servidor).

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
      "bannerUrl": null,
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

### Editar servidor

```http
PATCH /servers/{serverId}
Content-Type: application/json
X-User-Id: <uuid>
```

Edición parcial de la configuración general (SCRUM-53). Request, con al menos
un campo:

```json
{
  "name": "Nuevo nombre",
  "iconUrl": "http://localhost:9000/discordia-media/server_icon/uuid.png",
  "bannerUrl": null
}
```

- `name`: mismas reglas que al crear (entre 1 y 100 caracteres después de
  quitar los espacios externos).
- `iconUrl` / `bannerUrl`: misma validación que el `iconUrl` del crear (URL
  bajo `MEDIA_PUBLIC_BASE_URL`, se guarda sin espacios externos) o `null` para
  quitar la imagen. Cada una con su propio purpose: `iconUrl` →
  `<base>/server_icon/<uuid4>.<jpeg|png|webp>`, `bannerUrl` →
  `<base>/server_banner/<uuid4>.<jpeg|png|webp>`.
  Los clientes obtienen la URL en `discordia-media` (`POST /media/presign` con
  `purpose` `server_icon` o `server_banner`, que validan formato JPEG/PNG/WebP y
  tamaño de hasta 5 MB). Servers exige ese purpose en la key, así que un PDF o un
  MP4 subido como `attachment` (o el banner como ícono) da 400 y no se guarda.
- Un campo ausente no se toca. Campos desconocidos o cuerpo vacío → **400**.
- Si algún campo es inválido no se guarda nada.
- El banner personalizado es un beneficio del nivel 2 de boost (15 boosts
  activos, ver [Boosts](#boosts-de-un-servidor)). Sin ese nivel, poner un banner
  nuevo responde **403** con `code: CUSTOM_BANNER_LOCKED`; quitarlo (`null`) o
  repetir el actual se permite. El único punto de chequeo es `canUseServerBanner`
  en `src/modules/servers/server-banner.ts`.

Permiso: el owner o un miembro con un rol que tenga `ADMINISTRATOR` (la misma
regla que la administración de canales, `requireServerAdministration`). Los
permisos por defecto, `MANAGE_ROLES` y `CREATE_INVITES` no alcanzan.

Responde **200** con el servidor vigente:

```json
{
  "id": "uuid",
  "name": "Nuevo nombre",
  "iconUrl": "http://localhost:9000/discordia-media/server_icon/uuid.png",
  "bannerUrl": null,
  "ownerId": "uuid",
  "createdAt": "2026-09-15T12:00:00.000Z",
  "updatedAt": "2026-10-29T15:00:00.000Z"
}
```

Si el cambio se guarda, en la misma transacción se persiste
[`server.updated`](#serverupdated) en la outbox. Si los valores enviados son
iguales a los actuales responde **200** sin escribir, sin evento y sin cambiar
`updatedAt`.

Errores (Problem Details):

| Status | Cuándo                                                 | `detail`                                                                                                                    |
| ------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| 400    | `serverId` no es UUID                                  | `serverId must be a UUID`                                                                                                   |
| 400    | JSON inválido                                          | `invalid JSON body`                                                                                                         |
| 400    | cuerpo que no es objeto                                | `body must be a JSON object`                                                                                                |
| 400    | cuerpo vacío o campos desconocidos                     | `body must contain name, iconUrl or bannerUrl and no unknown fields`                                                        |
| 400    | nombre vacío o de más de 100                           | `name must contain between 1 and 100 characters`                                                                            |
| 400    | imagen inválida                                        | `iconUrl must be a non-empty string or null` / `bannerUrl must be a non-empty string or null`                               |
| 400    | imagen fuera del almacenamiento de media               | `iconUrl must be a URL from the Discordia media service (<base>/...)` (ídem `bannerUrl`)                                    |
| 400    | imagen de media de otro purpose                        | `iconUrl tiene que ser una imagen subida a media con el propósito "server_icon" (…)` (ídem `bannerUrl` con `server_banner`) |
| 401    | sin identidad                                          | —                                                                                                                           |
| 403    | no es owner ni `ADMINISTRATOR`, incluido un no miembro | `only the server owner or an administrator can edit the server`                                                             |
| 403    | servidor suspendido (después del chequeo de permiso)   | `server is suspended`                                                                                                       |
| 404    | servidor inexistente                                   | `server not found`                                                                                                          |
| 405    | otro método (`Allow: PATCH, DELETE`)                   | —                                                                                                                           |
| 413    | cuerpo mayor a 16 KiB                                  | —                                                                                                                           |
| 415    | `Content-Type` distinto de `application/json`          | —                                                                                                                           |

## Modelo `Server`

- `id`: UUID generado por el servicio;
- `name`: `VARCHAR(100)`, obligatorio;
- `iconUrl`: `TEXT NULL`, referencia opcional a media;
- `bannerUrl`: `TEXT NULL`, referencia opcional a media (purpose `server_banner`);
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

La autorización depende de `InvitePermissionChecker`. Su implementación
`PrismaInvitePermissionChecker` permite **crear** al owner, a miembros con
ADMINISTRATOR mediante roles o a miembros con CREATE_INVITES en roles/defaults.
Se exige Membership real para heredar defaults. MANAGE_ROLES no basta.
Se comprueba antes de generar el código y se revalida dentro de la transacción
serializable que persiste invitación y outbox, leyendo roles del mismo servidor.
La revocación conserva su política dummy permisiva anterior: es deuda pendiente,
no un privilegio concedido por CREATE_INVITES. Preview, join y demás operaciones
no cambian. Todo el dominio de invitaciones está en Servers; no se agregan
endpoints internos ni se requiere otro microservicio para esta autorización.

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
la outbox, más un `ownership.transfer.cancelled` (`reason: "RECIPIENT_LEFT"`)
por cada transferencia cancelada. No cambia `Server.ownerId`, el servidor, sus canales ni otras
membresías. Un fallo de outbox revierte todos esos cambios.

Después del commit, los endpoints de canales y el check interno consultan la
Membership actual y rechazan operaciones nuevas. Servers publica la outbox
con los campos del payload tanto en el envelope como en el nivel superior
para compatibilidad. Notifications propaga la revocación al cliente y Messaging
consume `membership.revoked` para desconectar sus sockets mediante Redis.
La entrega es eventual y requiere broker, relay y consumidores disponibles.
El consumidor actual desconecta todas las sesiones de canales del usuario,
sin limitar la revocación al `serverId` afectado.

---

### Expulsar a un miembro (Kick)

```http
DELETE /servers/{serverId}/members/{membershipId}
```

Sin body. El Gateway exige JWT y reemplaza `X-User-Id` por la identidad autenticada;
Servers valida los UUID y la autoridad en la transacción. Solo el owner o un
miembro con un rol `ADMINISTRATOR` pueden expulsar. `MANAGE_ROLES` por sí solo
no autoriza. Se reutiliza `RoleBanPermissionChecker`: para un administrador,
el rol más alto del objetivo debe ser estrictamente inferior al suyo. El owner
no tiene esa restricción, pero nadie puede expulsar al owner ni a sí mismo.

Respuesta `204 No Content`. Errores Problem Details: `400` UUID inválido o
autoexpulsión, `401` sin identidad, `403` sin permiso o jerarquía insuficiente,
`404` servidor/membresía inexistente o de otro servidor, `409` con código
`OWNER_CANNOT_BE_KICKED` para el owner (o el conflicto existente de suspensión).
`405` incluye `Allow: DELETE`. Un error técnico que agota los retries conserva
el manejo compartido `500`; nunca confirma una eliminación parcial.

En una única transacción Serializable se revalidan autoridad, jerarquía y
ownership vigentes, se elimina la Membership (las asignaciones MembershipRole
se eliminan por FK cascade), se cancelan las transferencias PENDING cuyo
destinatario era ese miembro y se inserta un `membership.revoked`,
`reason: "KICKED"`, en la outbox, más un `ownership.transfer.cancelled`
(`reason: "RECIPIENT_KICKED"`) por cada transferencia cancelada. Si algo falla no se confirma ningún cambio.
Los retries del helper no duplican eventos. La carrera con abandono o con
otro Kick produce una sola remoción; repetir sobre una membresía ausente
responde `404` sin efectos adicionales.

No se crea ServerBan, no se eliminan roles ni canales. El usuario puede volver
mediante una invitación válida y obtiene una nueva `membershipId`. Por eso el
endpoint usa esa identidad, no `userId`: un DELETE antiguo nunca elimina el
reingreso. Los clientes deben descartar la fila tras éxito y recargar la lista;
Mobile puede reutilizar `serversApi.kickMember(serverId, membershipId)` de Core.

Las consultas y operaciones posteriores al commit pierden acceso inmediatamente.
La propagación realtime usa el relay/outbox y los consumidores existentes:
Notifications emite la revocación al usuario y `member.removed` al servidor;
Web sale del servidor y refresca miembros. Messaging consume el mismo evento
para desconectar los sockets del usuario mediante el adaptador Redis entre
instancias. Es eventual: una interrupción del broker demora ese cierre.
El consumidor actual desconecta todas las sesiones de canales del usuario,
no solamente las del servidor afectado; Kick no cambia esa limitación ni
introduce infraestructura nueva. Los clientes revalidan al recuperar foco.

---

### Aislar temporalmente a un miembro (timeout)

```http
PUT    /servers/{serverId}/members/{membershipId}/timeout
DELETE /servers/{serverId}/members/{membershipId}/timeout
```

En la interfaz se llama "Aislar temporalmente". Mientras dura, el miembro no
puede enviar mensajes ni hablar por voz, pero sigue en el servidor: ve los
canales y puede entrar a voz como oyente.

**Autoridad.** Es la misma que kick: owner o miembro con un rol `ADMINISTRATOR`
(se reutiliza `RoleBanPermissionChecker`), y solo sobre alguien cuyo rol más
alto sea estrictamente inferior. Nadie puede aislarse a sí mismo (`400`), aislar
al owner (`409 OWNER_CANNOT_BE_TIMED_OUT`) ni aislar a un miembro con
`ADMINISTRATOR` (`409 ADMINISTRATOR_CANNOT_BE_TIMED_OUT`). Un servidor
suspendido responde `403` con `detail: "server is suspended"` (como el resto del módulo).

**Aislar.** Body:

```json
{ "durationSeconds": 600, "reason": "flood" }
```

- `durationSeconds` tiene que ser uno de `60, 300, 600, 3600, 86400, 604800`;
  cualquier otro valor devuelve `400`.
- `reason` es opcional, se recorta y admite hasta 512 caracteres.

Respuesta `200`:

```json
{ "userId": "uuid", "until": "2026-11-14T12:10:00.000Z" }
```

- `until = ahora + durationSeconds`, calculado con el reloj de Servers.
- Volver a aislar reemplaza `until` (upsert): hay una sola fila por
  (servidor, usuario) en `MemberTimeout`.
- El aislamiento va por `userId` y no se borra con la Membership: irse y volver
  por invitación no lo levanta.

**Levantar.** Sin body. Responde `204` aunque el miembro no estuviera aislado o
el aislamiento ya hubiera vencido. Es idempotente porque lo que se pide es un
estado final, y un `404` sería un falso error si vence justo mientras el
moderador confirma. Una Membership inexistente sí da `404`, igual que en kick.

**Consultar el propio aislamiento.**

```http
GET /servers/{serverId}/members/me/timeout
```

Responde `200 { "timedOutUntil": "2026-11-14T12:10:00.000Z" | null }` con
`Cache-Control: private, no-store`. Es para que el aislado muestre "Aislado hasta …"
sin paginar la lista de miembros ni deducirlo de la falta de `SEND_MESSAGES`, que
también ocurre en canales de solo lectura.

- La regla de acceso es la misma que la de la lista de miembros: solo miembros
  (`403` si no), `404` si el servidor no existe y `403` con
  `detail: "server is suspended"` si está suspendido.
- El owner siempre recibe `null`.

**Errores.** Usan Problem Details: `400`, `403`, `404`, `409`, `405` (con
`Allow: PUT, DELETE`) y `415`. El único `401` posible es el compartido por falta
de `X-User-Id`, que el Gateway siempre inyecta.

**Efecto.** Un aislamiento está vigente mientras `ahora < until`; una fila
vencida equivale a "no aislado" y no hace falta ningún job (CA2). Mientras está
vigente:

- el endpoint interno de membresía y `GET /servers/{serverId}/channels` quitan
  `SEND_MESSAGES`, `MENTION_ROLES`, `MENTION_EVERYONE` y `PIN_MESSAGES`;
- `VIEW_CHANNEL` y `CONNECT_VOICE` se conservan;
- `MANAGE_MESSAGES` también: el aislamiento limita escribir y hablar, no moderar.
  Un moderador aislado puede seguir eliminando mensajes;
- el endpoint interno agrega `timedOutUntil`;
- `GET /servers/{serverId}/members` informa `timedOutUntil` (o `null`) en cada
  miembro.

El owner nunca figura aislado. Si alguien recibe `ADMINISTRATOR` después de que
lo aislaran, el aislamiento sigue aplicando y se le puede levantar.

**Eventos.** Se escriben en la misma transacción Serializable que el cambio:

- `member.timeout.updated` sale inmediato al aislar o reemplazar, y al levantar
  uno vigente con `until: null`.
- `member.timeout.expired` es diferido: se escribe en la outbox con
  `nextRetryAt = until` y el relay lo publica cuando vence.

Ambos son solo avisos: los consumidores vuelven a consultar los permisos.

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
  usuario, si existe, y persiste un `ownership.transfer.cancelled`
  (`reason: "RECIPIENT_BANNED"`) por cada una, aunque no fuera miembro;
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

### Registro de auditoría de moderación

```http
GET /servers/{serverId}/audit-log?limit=50&cursor=<opaque>
GET /servers/{serverId}/audit-log/participants
Authorization: Bearer <access-token>
```

Ambas consultas verifican el access JWT y su revocación en Servers, incluso al
acceder directamente al servicio. `X-User-Id` y `X-User-Role` no autorizan estas
rutas. El propietario o un miembro con un rol `ADMINISTRATOR` del mismo servidor
puede consultar el registro. Ser staff de plataforma o administrador de otro
servidor no concede acceso. Los permisos se comprueban en cada petición, incluida
la paginación y la consulta de participantes. Un servidor suspendido rechaza estas
consultas; el staff puede investigarlo mediante su expediente.

El historial devuelve `{ data, nextCursor }`. Cada acción contiene `id`, `action`,
`actorId`, `userId`, `occurredAt`, `reason` y `until`. `actorId` puede ser `null`
cuando no se conserva el responsable. Incluye estas medidas:

| `action`          | Medida registrada                   |
| ----------------- | ----------------------------------- |
| `SERVER_BANNED`   | Baneo                               |
| `SERVER_UNBANNED` | Levantamiento de baneo              |
| `SERVER_KICKED`   | Expulsión                           |
| `TIMEOUT_APPLIED` | Aislamiento temporal                |
| `TIMEOUT_REMOVED` | Levantamiento manual de aislamiento |

Reutiliza el historial de medidas de los expedientes y conserva acciones sobre
antiguos miembros. Las renovaciones de sesión y salidas voluntarias no forman
parte de este registro. No requiere otra migración.

Los filtros son combinables y se aplican antes de paginar:

| Parámetro | Valores                                                               |
| --------- | --------------------------------------------------------------------- |
| `action`  | Una de las acciones de la tabla anterior                              |
| `actorId` | UUID del responsable, o `none` para acciones sin responsable          |
| `userId`  | UUID del usuario afectado                                             |
| `order`   | `desc` (recientes primero, predeterminado) o `asc` (antiguos primero) |
| `limit`   | De 1 a 100; predeterminado 50                                         |
| `cursor`  | Cursor opaco devuelto en `nextCursor`                                 |

El orden se mantiene estable por fecha e ID. Al cambiar filtros u orden se inicia
la consulta sin cursor. `nextCursor: null` indica que no quedan más acciones.

`/participants` devuelve `{ actorIds, userIds }`, con los IDs únicos de todo el
historial del servidor, incluidos antiguos miembros y responsables no registrados
(`null`). No acepta parámetros de consulta. Ambos endpoints responden con
`Cache-Control: private, no-store`.

Errores: **400** para UUID, filtros o cursores inválidos, campos desconocidos o
parámetros duplicados; **401** para token ausente, inválido, vencido o revocado;
**403** para falta de permisos o servidor suspendido; **404** para servidor
inexistente; **405** para métodos distintos de GET.

### Reportes de un servidor

```http
POST  /servers/{serverId}/reports
GET   /servers/{serverId}/reports?status=PENDING&limit=50&cursor=<opaque>
PATCH /servers/{serverId}/reports/{reportId}
```

Los tres requieren el header temporal `X-User-Id`. Quién revisa lo decide
`ReportPermissionChecker` (`canReview` y `reviewerIds`). La implementación por
defecto, `RoleReportPermissionChecker`, autoriza al owner y a los miembros con
un rol que tenga alguno de `REPORT_REVIEW_PERMISSIONS` (hoy solo
`ADMINISTRATOR`). Para sumar un permiso de moderación alcanza con agregarlo a
esa lista: los endpoints y el aviso en tiempo real usan la misma política.

#### Reportar

```json
{ "targetType": "MESSAGE", "messageId": "uuid", "reason": "Insultos" }
{ "targetType": "USER", "userId": "uuid", "reason": "Spam por MD" }
```

Cualquier miembro. `reason` es obligatorio (se recorta, de 1 a 512
caracteres). Campos desconocidos o mezclados (`userId` en un reporte de
mensaje, por ejemplo) responden **400**.

Reglas, en este orden: servidor inexistente → **404**; no es miembro →
**403**; servidor suspendido → **403**; reportarse a sí mismo o a un mensaje
propio → **400**; usuario que no es miembro → **404**.

Un reporte de mensaje lo busca en discordia-messaging
(`GET /internal/messages/{messageId}`, con `x-internal-token` si
`INTERNAL_SERVICE_TOKEN` está definido; URL en `MESSAGING_SERVICE_URL`). Si no
existe, está borrado, es de otro servidor o de un canal que quien reporta no
puede ver, responde **404** sin distinguir los casos. Si messaging no responde,
**503**. Guarda una copia del texto (`messageContent`) y de los adjuntos
(`messageAttachments`: imágenes, videos, archivos y GIFs, con la forma del
contrato de messaging): el moderador ve lo que se reportó aunque después se edite
o se borre. Un adjunto mal formado se descarta; si messaging no manda
`attachments`, queda `[]`.

**CA 2:** a lo sumo un reporte `PENDING` por miembro y contenido (índice único
parcial `ServerReport_one_pending_per_reporter_target`). Repetirlo responde
**409** con `code: "REPORT_ALREADY_PENDING"`; dos envíos simultáneos dejan uno
solo. Otros miembros pueden reportar lo mismo, y una vez cerrado el reporte el
mismo miembro puede volver a reportarlo.

En la misma transacción `Serializable` crea el `ServerReport` y registra
`report.created`. Responde **201**:

```json
{
  "id": "uuid",
  "serverId": "uuid",
  "reporterId": "uuid",
  "targetType": "MESSAGE",
  "targetUserId": "uuid",
  "messageId": "uuid",
  "channelId": "uuid",
  "messageContent": "texto al momento de reportar",
  "messageAttachments": [
    {
      "url": "https://.../attachment/uuid.png",
      "name": "foto.png",
      "contentType": "image/png",
      "sizeBytes": 2048
    }
  ],
  "reason": "Insultos",
  "status": "PENDING",
  "createdAt": "2026-10-31T12:00:00.000Z",
  "resolvedBy": null,
  "resolvedAt": null
}
```

`targetUserId` es el usuario reportado o el autor del mensaje. En un reporte de
usuario `messageId`, `channelId`, `messageContent` y `messageAttachments` son
`null`. Los reportes de mensaje creados antes de guardar adjuntos devuelven
`messageAttachments: []`. Un GIF trae además `kind: "gif"`, `stillUrl`, `gifUrl`,
`width` y `height` cuando messaging los informa.

#### Listar reportes

Solo quien revisa (**403** si no). Filtra por `status` (`PENDING` por defecto,
`RESOLVED` o `DISMISSED`) y devuelve `{ "data": [Report], "nextCursor":
"string|null" }` del más nuevo al más viejo, con `Cache-Control: private,
no-store`. `limit` y `cursor` como en el listado de miembros.

#### Resolver o descartar

```json
{ "status": "RESOLVED" }
```

Solo quien revisa. `RESOLVED`: se tomó una medida; `DISMISSED`: no
corresponde. Solo cierra reportes `PENDING`: si ya estaba cerrado responde
**409** con `code: "REPORT_ALREADY_CLOSED"`. Reporte de otro servidor o
inexistente → **404**. Registra `report.resolved` y responde **200** con el
reporte cerrado (`resolvedBy`, `resolvedAt`).

Borrar el servidor borra sus reportes (`onDelete: Cascade`).

---

### Palabras prohibidas de un servidor

```http
GET /servers/{serverId}/word-filter
PUT /servers/{serverId}/word-filter
Content-Type: application/json
X-User-Id: <UUID del actor>

{ "words": ["spoiler", "troll"] }
```

Filtro automático de mensajes: `Server.blockedWords` es la lista de palabras
prohibidas del servidor. Messaging la recibe en check-membership
(`blockedWords`, ver [Endpoint interno de membresía](#endpoint-interno-de-membresía))
y rechaza con `422 blocked_words` los mensajes que contengan alguna.

Los dos métodos responden `200 { serverId, words, canManage: true }` con
`Cache-Control: private, no-store`. Quién modera lo decide
`WordFilterPermissionChecker`; la implementación por defecto,
`RoleWordFilterPermissionChecker`, autoriza al owner (aun sin Membership) y a los
miembros con un rol que tenga alguno de `WORD_FILTER_MANAGE_PERMISSIONS` (hoy
solo `ADMINISTRATOR`). Para sumar un permiso de moderación alcanza con agregarlo
a esa lista. El resto, incluidos los miembros comunes, recibe `403` también en el
`GET`: la lista no se les revela.

`PUT` reemplaza la lista completa (`[]` apaga el filtro). Reglas del body:

- Solo el campo `words`, un array de strings; no se aceptan campos desconocidos.
- Cada palabra se guarda sin espacios externos, en minúsculas y en NFC.
- Una palabra es **un único token de letras o números** (con tildes), de 1 a
  `MAX_BLOCKED_WORD_LENGTH` (32) caracteres. Sin espacios, guiones ni signos:
  messaging bloquea por palabra completa y una frase nunca coincidiría.
- Se deduplica sin distinguir mayúsculas ni tildes ("camión" y "camion" son la
  misma; queda la primera) conservando el orden de carga.
- Hasta `MAX_BLOCKED_WORDS` (100) palabras después de deduplicar. La migración
  agrega el CHECK `Server_blockedWords_max`, que lo exige también ante SQL directo.
- Si alguna palabra es inválida no se guarda ninguna.

Autorización, lectura y escritura ocurren en la misma transacción serializable.
Guardar la misma lista responde `200` sin escribir. No se publican eventos ni se
invalidan sesiones: check-membership lee la lista sin caché, así que el cambio se
aplica a todo mensaje enviado después del commit (CA2).

Errores Problem Details: UUID/body/palabra inválida o lista demasiado larga
`400`, identidad ausente `401`, sin autoridad `403`
(`only the server owner or an administrator can manage the blocked words`),
servidor suspendido `403` (`server is suspended`), servidor inexistente `404`,
método incorrecto `405` (`Allow: GET, PUT`), body demasiado grande `413`,
content-type incorrecto `415`.

### Emojis personalizados de un servidor

```http
GET    /servers/{serverId}/emojis
POST   /servers/{serverId}/emojis
DELETE /servers/{serverId}/emojis/{emojiId}
GET    /servers/emojis?ids=<uuid>,<uuid>
GET    /internal/emojis?ids=<uuid>,<uuid>&userId=<uuid>
Content-Type: application/json
X-User-Id: <UUID del actor>

{ "name": "party_blob", "objectKey": "emoji/<uuid>.png" }
```

Tabla `ServerEmoji`. Carga y elimina el owner (aun sin Membership) o un miembro
con un rol que tenga `MANAGE_EMOJIS` o `ADMINISTRATOR`
(`EMOJI_MANAGE_PERMISSIONS`, en `RoleEmojiPermissionChecker`). `MANAGE_EMOJIS`
es un permiso de rol: como `ADMINISTRATOR` y `MANAGE_ROLES`, no se acepta en
`defaultPermissions` ni en los overrides de canal. El resto recibe `403`
(`only the server owner or a member with MANAGE_EMOJIS or ADMINISTRATOR can manage emojis`).

**Listar** (`GET`, cualquier miembro y el owner): `200 { serverId, emojis, capacity, canManage }`
con los activos en orden de carga. `capacity` depende del nivel de boost (50, 100,
150 o 250, estáticos y animados juntos; ver [Boosts](#boosts-de-un-servidor)); `canManage` le dice a la UI si muestra la gestión.
Quien no es miembro recibe `403`.

**Cargar** (`POST`) en dos pasos:

1. El cliente pide `POST /media/presign` con `purpose: "emoji"`. Media ya
   rechaza con `422` un formato que no sea PNG, WebP o GIF o un archivo de más
   de 5 MB, **antes** de subir nada. Después sube el archivo con el `PUT` firmado.
2. Manda `{ name, objectKey }` acá. Servers:
   - exige que `objectKey` tenga la forma `emoji/<uuid>.<png|webp|gif>` (`400`);
   - autoriza (existencia `404` → permiso `403` → suspensión `403`);
   - valida el nombre: 2 a 32 letras sin tildes, números o `_` (`400`);
   - consulta el archivo **real** en media (`GET /media/objects/{key}`): si no
     existe, no es PNG/WebP/GIF o pesa más de 5 MB → `422 emoji_invalid_file`;
   - en una transacción Serializable vuelve a autorizar, cuenta los activos
     (`422 emoji_capacity_reached` si ya hay 50) y mira que no haya otro activo
     con el mismo nombre sin distinguir mayúsculas (`409 emoji_name_taken`).
     El índice parcial `ServerEmoji_active_name_per_server` lo garantiza
     también ante dos cargas simultáneas.
   - Responde `201` con el emoji. Un GIF queda `animated: true`.

Si la carga se rechaza **después** del permiso, servers borra el archivo del
storage (`DELETE /media/{key}`), salvo que ya sea la imagen de otro emoji: no
queda nada persistido (CA2). Sin permiso no se toca el archivo. Si media no
responde: `503`, y el archivo se conserva para reintentar.

**Eliminar** (`DELETE`): baja lógica (`deletedAt`, `deletedBy`), `204`. Libera
el lugar y el nombre. La imagen **queda** en el storage: los mensajes y
reacciones anteriores la siguen mostrando (CA3). Emoji inexistente, de otro
servidor o ya eliminado → `404`.

**Resolver** (`GET /servers/emojis?ids=`, cualquier usuario autenticado, hasta
100 ids): `200 { emojis: [{ id, serverId, name, url, animated, available }] }`,
incluidos los eliminados (`available: false`). Los clientes lo usan para
dibujar emojis de otros servidores o ya eliminados que aparecen en mensajes y
reacciones. `Cache-Control: private, max-age=60`.

**Interno** (`GET /internal/emojis?ids=&userId=`, messaging): devuelve solo los
que ese usuario puede usar ahora: activos, de un servidor no suspendido del que
es owner o miembro. Messaging lo llama al enviar, editar y reaccionar, solo si
el contenido trae emojis personalizados.

Formato en mensajes y reacciones (lo valida messaging): `<:nombre:id>` para un
emoji estático y `<a:nombre:id>` para uno animado.

No se publican eventos: los clientes vuelven a pedir la lista al abrir el
selector o el panel.

### Boosts de un servidor

Un miembro gasta puntos de su saldo para boostear el servidor. Servers guarda los
boosts (`ServerBoost`) y calcula el nivel; discordia-billing es dueño del saldo y
descuenta el precio (`BOOST_PURCHASE`, origen `server.boost` / id del boost).

| Nivel | Boosts activos | Cupo de emojis | Banner personalizado |
| ----- | -------------- | -------------- | -------------------- |
| 0     | 0 a 4          | 50             | no                   |
| 1     | 5              | 100            | no                   |
| 2     | 15             | 150            | sí                   |
| 3     | 30             | 250            | sí                   |

- `GET /servers/{serverId}/boosts`: cualquier miembro (y el owner). Devuelve
  `boostCount`, `level`, `benefits`, `nextLevel` (con `missingBoosts`, `null` en el
  nivel 3), `levels` y `myBoosts` (los boosts activos del actor).
- `POST /servers/{serverId}/boosts` (sin body): **201** con el mismo resumen más
  `boostId` y `levelChanged` (el boost alcanzó un umbral). Un miembro puede poner
  varios boosts. El precio lo decide billing (`BOOST_PRICE_POINTS`, 100 por defecto);
  el cliente lo consulta en `GET /billing/me/boost-quote`.
  - Sin saldo suficiente: **402** `BOOST_INSUFFICIENT_POINTS`, con `pricePoints`,
    `balance` y `missingPoints` en el Problem Details. No se registra nada.
  - Billing no responde: **503** `BOOST_CHARGE_UNAVAILABLE`. El boost queda
    `PENDING` (no cuenta) y el próximo `GET`/`POST` del mismo miembro repite el
    cobro con el mismo id: billing no cobra dos veces.
- `DELETE /servers/{serverId}/boosts/{boostId}`: retira un boost propio
  (**403** si es de otro, **404** si no está activo). No hay reembolso. Si el
  servidor cae por debajo de un umbral pierde el nivel; al perder el nivel 2 se
  quita el banner y se publica `server.updated` con `changedFields: ["bannerUrl"]`.
  Los emojis que ya superan el cupo nuevo se conservan, pero no se pueden cargar más.
- Los boosts son permanentes: no vencen ni se pierden al salir del servidor.
- Servidor suspendido: **403**, como el resto de las operaciones.

Configuración: `BILLING_SERVICE_URL` (por defecto `http://localhost:4060`) y, si
está definido, `INTERNAL_SERVICE_TOKEN` (se envía como `x-internal-token`).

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
solo resuelve la transferencia y no cambia el ownership.

Eventos de outbox (para los avisos de notifications), en la misma transacción:

- crear: `ownership.transfer.requested`, solo cuando se crea de verdad (`201`);
  el `200` idempotente no lo repite;
- aceptar: `ownership.transferred` (ahora también con `requestedAt`);
- rechazar: `ownership.transfer.rejected`;
- cancelar (el owner): `ownership.transfer.cancelled` con `reason: "OWNER"`. Las
  cancelaciones porque el destinatario se fue, fue expulsado o vetado publican
  el mismo evento con `RECIPIENT_LEFT`, `RECIPIENT_KICKED` o `RECIPIENT_BANNED`.

Repetir una resolución ya aplicada no genera otro evento.

Aceptar, rechazar y cancelar son idempotentes al repetir la misma resolución
autorizada. Intentar resolver una transferencia ya resuelta con un resultado
distinto devuelve `409`. La aceptación también devuelve `409` si el
destinatario dejó de ser miembro o si cambió el owner. UUID, identidad, body y
método inválidos usan Problem Details y los códigos documentados en OpenAPI.

Las resoluciones concurrentes se serializan: una sola transición puede
confirmarse y los retries observan el estado ganador.

## Listar roles

```http
GET /servers/{serverId}/roles
X-User-Id: <UUID>
```

Cualquier miembro del servidor (o el owner) puede listar los roles. Devuelve
`200 { "data": [Role] }` ordenados por `position` descendente (el de mayor
jerarquía primero) y luego por `id`. Un no-miembro recibe `403`; un servidor
inexistente, `404`. Lo consume el autocompletado de menciones a roles (CA2):
necesita los ids y nombres de los roles del servidor.

## Listar miembros por rol

`GET /servers/{serverId}/roles/{roleId}/members?limit=50&cursor=...`

Requiere identidad mediante el mecanismo actual de Servers. Pueden consultar el
owner (incluso sin Membership) y miembros reales con `ADMINISTRATOR` o
`MANAGE_ROLES` en un rol asignado. No exige poder editar el rol consultado:
se pueden auditar roles superiores o con permisos fuera del alcance del gestor.
Defaults y overrides de canal nunca conceden esta autoridad.

Respuesta `200`, con `Cache-Control: private, no-store`:

```json
{
  "data": [
    {
      "membershipId": "11111111-1111-4111-8111-111111111111",
      "userId": "22222222-2222-4222-8222-222222222222",
      "joinedAt": "2026-10-21T12:00:00.000Z"
    }
  ],
  "nextCursor": null,
  "total": 1
}
```

- Solo asignaciones directas `MembershipRole` al rol de ese servidor. Compartir
  permisos efectivos, defaults o bypass de owner/ADMINISTRATOR no implica tenerlo
  asignado. Un miembro con varios roles aparece una sola vez.
- No devuelve nombres, avatares ni datos personales de Users. El cliente resuelve
  perfiles mediante los contratos existentes.
- Paginación keyset en PostgreSQL: `joinedAt ASC`, ID de Membership `ASC` como
  desempate. `limit`: entero entre 1 y 100, 50 por defecto. `cursor`: nextCursor
  opaco recibido previamente. Se rechazan límites/cursores repetidos o inválidos
  y parámetros desconocidos. No hay offset ni paginación en memoria.
- `total` cuenta todas las asignaciones del rol dentro del servidor, no solo las
  posteriores al cursor. Un rol existente sin asignaciones devuelve
  `{ "data": [], "nextCursor": null, "total": 0 }`.
- Página, conteo, existencia y autorización se leen dentro de una transacción
  serializable con los retries existentes. Cada request refleja un snapshot
  consistente de datos confirmados; **no hay un snapshot compartido entre páginas**.
  Ante cambios concurrentes, el total puede variar; asignaciones nuevas anteriores
  al cursor no aparecerán al continuar. Las eliminaciones dejan de aparecer y no
  invalidan el cursor aunque se borre la asignación que lo originó. Para una nueva
  auditoría completa, comenzar sin cursor. El total permite advertir cuántos
  miembros perderán el rol, pero es informativo y puede cambiar antes de DELETE;
  no sustituye su validación transaccional. El borrado elimina todas las
  asignaciones vigentes.
- No modifica asignaciones, permisos, Membership ni Outbox. No requiere migración.

Errores Problem Details: `400` IDs/query inválidos; `401` identidad ausente o
inválida; `403` sin autoridad (incluye miembros comunes y usuarios ajenos);
`404` servidor/rol inexistente o rol de otro servidor para un actor autorizado;
`405` con `Allow: GET`; `500` genérico. La autorización se comprueba antes de
consultar las asignaciones del rol.

## Configurar rol predeterminado (opcional)

`PUT /servers/{serverId}/default-role`

Solo el owner puede establecer, cambiar o quitar esta configuración. Un miembro
con ADMINISTRATOR o MANAGE_ROLES no puede hacerlo por ese permiso. Se valida el
estado activo del servidor y que el rol exista dentro del mismo servidor.

Body requerido, sin campos adicionales:

```json
{ "roleId": "11111111-1111-4111-8111-111111111111" }
```

Para quitarlo se envía explícitamente `{ "roleId": null }`. Omitir roleId es 400.
Respuesta `200`:

```json
{
  "serverId": "22222222-2222-4222-8222-222222222222",
  "defaultRoleId": "11111111-1111-4111-8111-111111111111"
}
```

La respuesta usa `defaultRoleId: null` cuando no hay rol configurado. El mismo
campo se agrega a `GET /servers/{serverId}/roles/management-context`, sin cambiar
el listado de roles usado para menciones. No se agrega otro GET redundante.
El cliente puede usar `actor.isOwner` para ofrecer la configuración; PUT siempre
revalida ownership. Los errores usan Problem Details: 400 input inválido, 401 sin
identidad, 403 no-owner/suspendido, 404 servidor/rol inexistente o rol ajeno,
405 con Allow PUT, 409 si cambió un recurso referenciado, 413/415 para el body y
500 genérico.

### Asignación y compatibilidad

- No se crea ningún rol automático (@everyone, Miembro, etc.). Es opcional y los
  servidores existentes y nuevos comienzan con `defaultRoleId = null`.
- **No es Server.defaultPermissions.** Los defaults siguen siendo permisos base
  para los miembros; el rol predeterminado es una asignación MembershipRole real.
  Sus permisos y overrides participan del cálculo existente sin duplicarlos.
- Solo una Membership realmente nueva recibe el rol, junto con el incremento de
  usos y `membership.added`, en una única transacción. La PK de MembershipRole
  evita duplicados. Si falla la asignación o la outbox, todo se revierte.
- Cambiar/quitar el predeterminado no modifica miembros ni asignaciones previas.
  Tampoco un join idempotente agrega, reemplaza o recupera roles de un miembro que
  ya existe. Una asignación puede administrarse después mediante la API actual.
- Abandonar o ser baneado elimina la Membership y sus roles por cascade. Un
  reingreso permitido (tras levantar el ban, si corresponde) recibe el
  predeterminado vigente, no los roles anteriores. Levantar un ban por sí solo
  no crea una Membership. Transferir ownership tampoco crea ni reactiva miembros.
- La creación del servidor crea la Membership del owner cuando aún no hay un rol
  configurable; no crea ni asigna un rol implícito al owner.
- El join usa `FOR SHARE` sobre la fila concreta de Server dentro de la transacción
  serializable. Esto bloquea el cambio de defaultRoleId hasta el commit del join,
  pero permite joins concurrentes. Si el cambio confirma primero, el join lee el
  nuevo valor o reintenta su snapshot. No hay I/O remoto dentro del lock: si los
  checkers locales de bans cambian, esta integración debe revisarse.
- Configurar no emite un evento nuevo. El join mantiene el contrato actual de
  membership.added, sin agregar campos o consumidores unilateralmente.

### Integridad y eliminación de roles

La migración `20261024000000_server_default_role` agrega el campo nullable y una
FK compuesta PostgreSQL `(defaultRoleId, id) -> Role(id, serverId)` con NO ACTION.
Protege contra roles ajenos, referencias inexistentes y borrado del seleccionado,
incluso mediante SQL. Permite eliminar el servidor completo con sus roles.
La FK también se representa en Prisma mediante `Server.defaultRole`, de modo que
Migrate conserva la relación. `20261025000000_default_role_prisma_compatibility`
agrega generación de UUID v4 en PostgreSQL para Server.id, manteniendo TEXT y los
IDs existentes: evita que compartir ese campo con la relación opcional dependa
del default de cliente `uuid()`. No cambia el contrato HTTP ni las asignaciones.
Aplicar la migración correctiva antes de ejecutar el cliente regenerado. La
migración original no se modifica y la FK mantiene su nombre y protección.

DELETE comprueba `server.defaultRoleId === role.id` dentro de la misma transacción y
rechaza con 409 DEFAULT_ROLE_CANNOT_BE_DELETED hasta elegir otro rol o quitar el predeterminado. La FK es la
última defensa ante carreras entre seleccionar y eliminar, no un reemplazo de
ese error de negocio explícito. La renumeración/reordenamiento no cambia el ID
seleccionado. Ver ADR-0006.

## Eliminar rol

```http
DELETE /servers/{serverId}/roles/{roleId}
X-User-Id: <UUID del actor>
```

Respuesta **204 No Content**, sin body. No exige que el rol esté desasignado ni
un conteo previo. El cliente puede consultar el `total` de GET roles/{roleId}/members
para confirmar cuántos miembros perderán la asignación; es solo informativo.

- Owner tiene autoridad inherente. ADMINISTRATOR y MANAGE_ROLES deben provenir
  de roles asignados a una Membership real y solo gestionan roles estrictamente
  inferiores al suyo. Se reutiliza la política de edición: MANAGE_ROLES sin
  ADMINISTRATOR tampoco puede eliminar roles con permisos fuera de su alcance.
- Ningún actor puede borrar el rol predeterminado: **409** con código
  `DEFAULT_ROLE_CANNOT_BE_DELETED`. Se debe cambiar/quitar esa configuración antes.
  Rechazar no modifica asignaciones, posiciones ni overrides. No se protege un rol
  por nombre o posición ni se confunde con Server.defaultPermissions.
- Una única transacción serializable valida autoridad, rol y predeterminado;
  incrementa las versiones de los canales afectados, borra el rol y compacta.
  Las FKs cascade eliminan MembershipRole y ChannelRolePermission. Memberships,
  canales y otros roles se conservan. Los permisos de otros roles y defaults
  continúan aplicándose en consultas nuevas.
- Posiciones restantes: 0..N-1, mismo orden relativo. La compactación puede cambiar
  posiciones numéricas superiores como excepción estructural; no amplía la
  autoridad para PUT roles/order. La unicidad diferida existente se conserva.
- Cada canal que tenía un override del rol (incluso vacío) consume exactamente
  una versión; los demás no cambian. Un batch con versión anterior recibe
  **409 CHANNEL_PERMISSIONS_VERSION_CONFLICT**. No cambian los contratos batch.
  Al agotarse el contador se rechaza todo con **409 CHANNEL_PERMISSIONS_VERSION_EXHAUSTED**.
- Los retries serializables releen autoridad, predeterminado y overrides. Las
  escrituras parciales se revierten, incluidos los incrementos. DELETE repetido
  devuelve 404 sin volver a compactar ni consumir versiones. No se promete una
  respuesta idempotente ni deduplicación de petición.
- No existe un evento acordado de eliminación/invalidation de roles: no se
  publica uno nuevo ni un evento por miembro. Queda pendiente la propagación a
  Messaging y otros consumidores y la revocación de sesiones WebSocket activas.
  El protocolo de versión cubre las APIs de Servers, no borrados SQL arbitrarios.

Errores Problem Details: UUID inválido 400, identidad ausente/inválida 401,
autoridad/jerarquía/alcance insuficiente o suspensión 403, servidor/rol inexistente
o rol de otro servidor 404. Método incorrecto 405 con Allow DELETE; conflictos
de negocio/referencias 409; error inesperado 500 genérico. La autorización se
comprueba antes de revelar el rol. No hay cambios de schema o migraciones.
Ver ADR-0005 y ADR-0006.

## Crear rol (SCRUM-25)

```http
POST /servers/{serverId}/roles
Content-Type: application/json
X-User-Id: <UUID del actor>

{ "name": "Moderadores" }
```

El owner y miembros con ADMINISTRATOR o MANAGE_ROLES por roles asignados pueden
crear roles. Otros miembros o usuarios
ajenos reciben `403`; servidor inexistente, `404`. Identidad ausente/inválida
devuelve `401`. UUID, body, nombres vacíos o mayores a 100 caracteres tras trim
y campos desconocidos devuelven `400`. La colección admite GET y POST
(`405`, `Allow: GET, POST` para métodos no soportados).
Los errores usan Problem Details.

Responde `201` con `{ id, serverId, name, position, permissions, createdAt, updatedAt }`.
Los timestamps son ISO strings. El nombre se persiste con trim; el límite de 100
sigue la convención de Categories. No se exige unicidad del nombre en esta US.

`Role` tiene esos campos en PostgreSQL; `permissions` es `String[]` (`TEXT[]`),
compatible con los identificadores de permisos por strings de check-membership.
El conjunto inicial `DEFAULT_ROLE_PERMISSIONS` está explícitamente vacío (`[]`).
Esto no define un rol por defecto del servidor. Un rol vacío no aporta permisos
a check-membership.

La autorización, lectura del máximo y creación se ejecutan dentro de
`serializableTransaction`, con retries ante conflictos. El primer rol tiene
posición 0. El owner agrega en `maxPosition + 1`, con la mayor jerarquía.
Un actor no-owner inserta en la posición anterior de su rol más alto y se incrementan
en uno las posiciones de ese rol y todos los superiores. El nuevo queda inmediatamente
debajo del actor, sin modificar el orden relativo de roles existentes. Esta renumeración
atómica y la compactación tras DELETE son excepciones estructurales a la protección
de posiciones numéricas; el reordenamiento normal no puede desplazar roles protegidos.
El rol siempre comienza sin permisos.
Los roles se eliminan por cascade cuando se elimina su servidor.

SCRUM-26 agrega edición y ADMINISTRATOR para editar permisos; asignaciones y
reordenamiento aplican las restricciones jerárquicas siguientes. DELETE de roles está disponible según el contrato
anterior. No se genera `role.created`
porque no hay un consumidor identificado. Roles permanece preparado en su propio
módulo para futuras US.

## Roles de un miembro y capacidades del actor

```http
GET /servers/{serverId}/members/{membershipId}/roles
X-User-Id: <UUID del actor>
```

Lectura para los menús «Dar rol» y «Quitar rol». Requiere owner o Membership
real del actor en el servidor. Un miembro sin gestión puede consultar, pero sus
capacidades son false. El destinatario debe pertenecer al mismo servidor.
Devuelve todos los roles del servidor, ordenados por `position DESC, id ASC`:

```json
{
  "serverId": "aef94943-279e-46c8-a780-88892745314c",
  "membershipId": "fe970b28-46dc-45b5-b688-fcf720909975",
  "roles": [
    {
      "roleId": "50163d09-c8c0-4929-af11-c6a0efab2033",
      "name": "Miembro",
      "position": 0,
      "assigned": true,
      "canAssign": false,
      "canRemove": true,
      "assignUnavailableReason": "ROLE_ALREADY_ASSIGNED",
      "removeUnavailableReason": null
    }
  ]
}
```

Sin roles: `roles: []`. No se exponen permisos del rol, identidad del destinatario
ni detalles internos adicionales. Las razones son códigos estables, traducibles
por el cliente; ambas claves están siempre presentes y son null cuando la acción
está disponible. Se selecciona una sola razón, con esta prioridad:

| Código                            | Significado                                                          |
| --------------------------------- | -------------------------------------------------------------------- |
| `MISSING_MANAGE_ROLES_PERMISSION` | Sin autoridad de gestión por roles asignados.                        |
| `TARGET_PROTECTED`                | Destinatario owner, el propio actor o miembro de jerarquía superior. |
| `INSUFFICIENT_ROLE_HIERARCHY`     | Rol de igual o mayor jerarquía que el actor no-owner.                |
| `ROLE_PERMISSIONS_OUT_OF_SCOPE`   | MANAGE_ROLES sin ADMINISTRATOR no posee todos los permisos del rol.  |
| `ROLE_ALREADY_ASSIGNED`           | Asignación ya existente; no hay cambio que ofrecer.                  |
| `ROLE_NOT_ASSIGNED`               | Asignación ausente; no hay remoción que ofrecer.                     |

Owner sin límites de jerarquía o destinatario. Para otros actores se reutiliza
exactamente la política de PUT/DELETE: ADMINISTRATOR o MANAGE_ROLES por roles
asignados, jerarquía estrictamente inferior, sin autogestión ni gestión del owner
o miembros superiores. Los defaults ordinarios participan del alcance de un
gestor, pero nunca conceden autoridad de gestión. Overrides no participan.

`canAssign`/`canRemove` describen una acción **con efecto** sobre ese destinatario,
no solo la elegibilidad del rol de `management-context`. Una asignación existente
deshabilita «Dar rol», y una ausente deshabilita «Quitar rol»; esto no modifica la
idempotencia de PUT/DELETE: siguen devolviendo 204 en esos casos tras autorizar.

Snapshot serializable, sin escrituras ni eventos Outbox y sin consultas por cada
rol. `Cache-Control: private, no-store`. Las capacidades son orientativas: una
mutación posterior revalida todo dentro de su transacción y puede recibir 403
por cambios concurrentes. No cambia el listado de miembros ni el de menciones.

Errores Problem Details: UUID inválido 400; identidad ausente/inválida 401;
actor ajeno 403; servidor o Membership inexistente/ajena 404; método incorrecto
405 con `Allow: GET`; error inesperado 500 genérico. Para actores ajenos se
rechaza antes de consultar la Membership destinataria.

## Contexto administrativo de roles

```http
GET /servers/{serverId}/roles/management-context
X-User-Id: <UUID del actor>
```

Devuelve `200` con `Cache-Control: private, no-store`. Requiere owner o Membership
real en ese servidor; un miembro común puede consultar, pero recibe capacidades
de gestión en false. Falta identidad: `401`; UUID inválido: `400`; servidor ausente:
`404`; actor ajeno: `403`; otro método: `405`, `Allow: GET`; excepción inesperada:
`500` genérico. Todos los errores usan Problem Details. La identidad es la misma
que en los demás endpoints; el frontend usa su integración existente con Gateway,
no inventa una identidad a partir del body/query.

Respuesta:

```ts
{
  serverId: string;
  actor: {
    isOwner: boolean;
    hasAdministratorRole: boolean;
    hasManageRolesPermission: boolean;
    highestRolePosition: number | null;
    canCreateRoles: boolean;
    grantablePermissions: string[];
    reorderablePositions: number[];
  };
  roles: (RoleResponseDto & {
    assignedToActor: boolean;
    capabilities: {
      canEditPermissions: boolean;
      selectablePermissions: string[];
      requiredPermissions: string[];
      canAssignToEligibleMembers: boolean;
      canRemoveFromEligibleMembers: boolean;
      canReorder: boolean;
    };
  })[];
}
```

`roles` contiene todos los roles del servidor por position DESC e ID ASC, con los
mismos campos básicos del listado de menciones. No cambia el contrato ni la
autorización de `GET /servers/{serverId}/roles`: sigue devolviendo `{ data: Role[] }`
a cualquier miembro/owner y no incluye capacidades administrativas.

### Interpretación para el frontend

- `isOwner` refleja Server.ownerId, incluso sin Membership. Su posición máxima
  es null si no tiene roles, no una posición artificial infinita.
- `hasAdministratorRole` y `hasManageRolesPermission` describen permisos explícitos
  de roles realmente asignados. Un owner puede tener ambos false y administrar;
  un ADMINISTRATOR puede tener MANAGE_ROLES false y gestionar roles igualmente.
  Usar las capacidades calculadas, no inferirlas solamente de esos indicadores.
- `highestRolePosition` es el máximo de todos los roles asignados, aunque el más
  alto no conceda administración. Roles ajenos al servidor se excluyen.
- `canCreateRoles` usa la autorización de creación y verifica espacio en el entero
  de posiciones. Owner crea arriba; los demás debajo de su rol más alto, sin
  cambiar las reglas actuales de inserción.
- `grantablePermissions` es todo el catálogo para owner/ADMINISTRATOR; para gestor
  sin ADMINISTRATOR, su base real de roles/defaults válidos. Para miembro común,
  `[]`. No indica permisos efectivos de canal ni autoridad administrativa global.
- `canEditPermissions` combina jerarquía y la política conservadora de permisos
  **existentes**. No basta con que el rol sea inferior. `selectablePermissions`
  delimita el nuevo conjunto; es `[]` si el rol no es editable.
- `requiredPermissions` señala qué permisos propios no pueden quitarse en el PUT
  de permisos: ADMINISTRATOR, incluso para el owner; MANAGE_ROLES para no-owner.
  Esos toggles deben permanecer seleccionados. No es una prohibición general de
  reordenar el rol ni de gestionar sus asignaciones a otros miembros.
- `canAssignToEligibleMembers` y `canRemoveFromEligibleMembers` solo verifican el
  **rol**: nivel estrictamente inferior y permisos dentro del alcance del actor,
  salvo owner. El destinatario todavía debe existir en el servidor y cumplir
  la política de autogestión, ownership y jerarquía. Que el actor tenga el rol
  (`assignedToActor`) no impide asignárselo a otro miembro elegible.
- `reorderablePositions` enumera slots elegibles por posición descendente. Pueden
  ser discontinuos: por ejemplo `[2, 0]` si el rol de posición 1 está protegido.
  Esos slots pueden permutarse manteniendo los protegidos inmóviles. `canReorder`
  es false para todos si hay menos de dos roles movibles. No es un rango ni
  autoriza cualquier arrastre que desplace roles intermedios.

Ejemplo de capacidades de un gestor en posición 2, con MANAGE_ROLES y VIEW_CHANNEL:
un rol inferior con VIEW_CHANNEL es editable, selecciona únicamente esos dos
permisos, y es asignable a **destinatarios elegibles**. Un rol inferior con
CONNECT_VOICE no es editable, asignable, removible ni movible por ese gestor.
Un rol igual/superior tampoco lo es. El owner conserva sus facultades actuales.

La consulta comparte lectura de autoridad y helpers con las mutaciones, dentro
de una transacción serializable: servidor, Membership con roles y listado completo.
No consulta por cada rol, no accede a otros servicios y no persiste datos ni outbox.
No devuelve asignaciones de otros miembros ni sustituye una consulta futura de esas
asignaciones. No hay cambios de modelo o migraciones.

Es un snapshot orientativo, no una autorización reutilizable: toda mutación
revalida. Cambios concurrentes pueden producir `403`, `404` o invalidar el conjunto
completo de un reordenamiento (`400`). Refrescar el contexto después de mutaciones
y ante rechazos; no almacenar estas capacidades en JWT ni usar check-membership
de un canal para inferir gestión de roles de servidor.

## Jerarquía y reordenamiento de roles

Mayor `Role.position` significa mayor jerarquía. El nivel de un miembro es el
máximo de todos sus roles asignados (no solo el que concede ADMINISTRATOR).
Sin roles no tiene nivel administrativo; el owner tiene autoridad inherente.

```http
PUT /servers/{serverId}/roles/order
Content-Type: application/json
X-User-Id: <UUID del actor>

{ "roleIds": ["<rol más alto>", "<rol intermedio>", "<rol más bajo>"] }
```

El array debe contener todos los roles del servidor exactamente una vez, de mayor
a menor jerarquía. Devuelve `200` con `{ "data": [RoleResponseDto, ...] }` en ese orden.
UUIDs/body inválidos, duplicados, roles faltantes o ajenos devuelven `400`;
sin identidad `401`, sin autoridad o posiciones protegidas `403`, servidor ausente
`404`, método incorrecto `405` con `Allow: PUT`. Usa Problem Details y los límites
JSON habituales (`413`/`415`). `[]` solo es válido si el servidor no tiene roles.

El owner puede reordenar todo. Un miembro real con ADMINISTRATOR o MANAGE_ROLES por roles solo
puede cambiar posiciones estrictamente inferiores a su máximo actual: ninguna
posición igual/superior puede cambiar, ni puede elevar roles inferiores a ese nivel.
Un gestor sin ADMINISTRATOR tampoco puede mover un rol con permisos que él no posee,
incluso si es inferior. Un movimiento indirecto también cuenta: se verifica cada rol
cuya posición cambia, no solo el que el frontend arrastró.
Validación, lectura de autoridad y actualización se hacen en una transacción
serializable con los reintentos existentes. Una única actualización SQL permuta
las posiciones; la unicidad diferida evita conflictos intermedios al intercambiarlas.
Si una creación concurrente invalida el conjunto completo enviado, debe recargarse
el listado y reenviar el orden (puede responder `400` por conjunto incompleto).

La migración `20261021000000_role_hierarchy` normaliza por servidor ordenando
las posiciones anteriores ASC y desempata por ID ASC, asignando `0..N-1`.
No cambia permisos ni asignaciones. PostgreSQL exige posición no negativa y
unicidad `(serverId, position)` mediante una constraint `DEFERRABLE INITIALLY DEFERRED`.
La deferrabilidad es específica de SQL y no se expresa en Prisma. Las APIs mantienen
posiciones consecutivas; SQL directo podría introducir huecos, no duplicados.
Listados de roles y permisos del canal usan position DESC e ID ASC.
No se emiten eventos ni se invalidan sesiones.

## Asignar y quitar roles a miembros

```http
PUT /servers/{serverId}/members/{membershipId}/roles/{roleId}
DELETE /servers/{serverId}/members/{membershipId}/roles/{roleId}
X-User-Id: <UUID del actor>
```

Ambos endpoints no requieren body y responden `204` sin contenido. PUT es
idempotente: asignar otra vez el mismo rol no duplica la relación. DELETE también:
una relación ya ausente es éxito, siempre que servidor, Membership y Role existan.
`membershipId` identifica la fila Membership, no el userId externo.

El owner puede administrar cualquier asignación. Otros actores necesitan Membership
real y ADMINISTRATOR o MANAGE_ROLES por rol asignado: el rol debe ser estrictamente
inferior al máximo del actor y el destinatario de nivel igual o inferior.
No pueden asignar roles de su mismo nivel ni gestionar sus propias asignaciones
o las del owner. Un gestor sin ADMINISTRATOR no puede asignar ni quitar roles
que contengan algún permiso que él no posee, aunque ya estuvieran asignados.
Las restricciones son simétricas al asignar y quitar; incumplirlas devuelve `403`.
Las comprobaciones viven en RolesService dentro de la transacción. La identidad sigue siendo
`getUserId`/X-User-Id; falta identidad devuelve `401`, UUID inválido `400` y método
incorrecto `405` con `Allow: PUT, DELETE`. Errores usan Problem Details.

Membership y Role deben pertenecer al servidor de la ruta. Recursos ausentes o
de otro servidor devuelven `404` (`membership not found` o `role not found`),
sin escribir. La autorización, las validaciones y la mutación usan la misma
transacción serializable con retries del módulo. Un cambio de FK durante la
operación se traduce por el handler HTTP existente a `409`.

`MembershipRole` persiste el vínculo con PK compuesta `(membershipId, roleId)`.
PUT utiliza `createMany` con `skipDuplicates`; DELETE elimina exclusivamente el
vínculo indicado. Ambos FKs tienen cascade: eliminar Membership o Role borra
sus relaciones. El índice `roleId` facilita el cascade y futuras consultas.
No se elimina el rol ni se afectan otros miembros al quitar una asignación.

Los permisos derivados son la unión de los permisos de los roles asignados.
`unionRolePermissions` en `src/modules/roles/role-permissions.ts` produce strings
únicos ordenados, sin mutar los roles. Se puede consultar Membership incluyendo
`roles: { include: { role: true } }` y pasar sus roles a este helper. Quitar un rol
conserva un permiso si otro rol todavía lo concede. Sin roles, la unión es `[]`.

La asignación persiste la fuente de permisos; check-membership ya consulta estos
roles actuales. Aún no hay integración completa con consumidores Voice/Messaging
ni con Bans. No hay
rol por defecto. ADMINISTRATOR
habilita la edición de permisos descrita en SCRUM-26 y concede todo el catálogo
en check-membership. MANAGE_ROLES habilita gestión acotada de roles, no ese bypass.
No se emiten eventos Outbox: invalidación de permisos/sesiones deberá definirse
cuando se integren los consumidores reales.

## Editar permisos de un rol (SCRUM-26)

```http
PUT /servers/{serverId}/roles/{roleId}/permissions
Content-Type: application/json
X-User-Id: <UUID del actor>

{ "permissions": ["VIEW_CHANNEL", "SEND_MESSAGES"] }
```

El PUT reemplaza todos los permisos y devuelve `200` con RoleResponseDto:
`{ id, serverId, name, position, permissions, createdAt, updatedAt }`, con fechas
ISO y updatedAt actualizado por Prisma. `[]` es válido. Duplicados se eliminan
y el resultado se ordena, como hace el helper de unión de permisos.

El catálogo `VALID_PERMISSIONS` vive en `src/modules/roles/permissions.ts`:
ADMINISTRATOR, MANAGE_ROLES, CREATE_INVITES, VIEW_CHANNEL, SEND_MESSAGES, CONNECT_VOICE, MENTION_ROLES
(CA2: mencionar roles con `<@&roleId>`) y MENTION_EVERYONE (CA3: mencionar a todo
el servidor con `@everyone`). Los nombres son exactos y
case-sensitive; no se aceptan strings arbitrarios ni campos extra.
Check-membership usa el mismo catálogo para los permisos de canales y voz,
sin filtrar por tipo de canal. La migración agrega el CHECK PostgreSQL
`Role_permissions_valid`, específico de SQL y no representado por Prisma:
también rechaza strings desconocidos al escribir directamente en la DB.
Ampliar el catálogo requiere actualizar código, contrato y constraint mediante
una nueva migración. Si hubiera permisos desconocidos históricos, la migración
fallará para que se revise su correspondencia; no se borran ni reescriben datos.

La operación autoriza al owner por Server.ownerId, incluso sin Membership;
en otro caso exige Membership vigente en el servidor y ADMINISTRATOR o MANAGE_ROLES en la unión
de sus roles actuales. Roles de otro servidor no se incluyen. No confía en
permisos del cliente ni crea un rol especial para el owner. El administrador
no-owner únicamente puede editar roles estrictamente inferiores a su rol más alto;
roles iguales o superiores devuelven `403`.

ADMINISTRATOR puede conceder todo el catálogo. MANAGE_ROLES sin ADMINISTRATOR
solo puede gestionar permisos que posee en sus roles asignados y defaults válidos
del servidor; nunca se usan overrides para determinar permisos concedibles.
La política conservadora exige que **todos los permisos actuales y nuevos** del
rol estén dentro de ese conjunto: no puede ni limpiar un rol con privilegios
fuera de su capacidad. Esto protege también asignación, remoción y movimiento.
No-owner tampoco puede quitar MANAGE_ROLES de un rol propio asignado.

Antes de escribir se verifica que el rol pertenezca al servidor. Si el actor
tiene ese mismo rol asignado, el rol contiene ADMINISTRATOR y el nuevo conjunto
lo elimina, responde `403`. La regla aplica incluso al owner y a quien conserva
ADMINISTRATOR mediante otro rol. Mantenerlo en el rol propio está permitido.
No se agrega una regla de último administrador global.

Autorización, lectura de asignaciones, CA2 y actualización ocurren dentro de
la misma transacción serializable con retries, sin locks manuales. No se copian
permisos a Membership/MembershipRole ni se alteran sus filas: Role.permissions
es la fuente de verdad. Las siguientes lecturas de todos los miembros asignados
observan el nuevo conjunto y conservan permisos que también aporta otro rol.
ADMINISTRATOR adquirido por cualquier rol habilita esta edición inmediatamente;
si deja de pertenecer a la unión, las siguientes requests son rechazadas.

Errores Problem Details: UUID/body/permiso inválido `400`, identidad ausente
`401`, falta de autoridad o CA2 `403`, servidor/rol inexistente o rol ajeno `404`,
método incorrecto `405` (`Allow: PUT`), body demasiado grande `413`, content-type
incorrecto `415`, error inesperado `500` genérico. Un cambio de FK se maneja
con el `409` existente del handler HTTP.

La edición no modifica autorización de Voice ni Bans;
no implementa BAN_MEMBERS ni invalidación de sesiones/cache
ni eventos Outbox. La aplicación inmediata en esta US se refiere a permisos
derivados desde roles actuales, a la autorización de este endpoint y a las
siguientes consultas de check-membership. No invalida conexiones existentes.

## Permisos por defecto de los miembros (CA2)

```http
GET /servers/{serverId}/permissions
PUT /servers/{serverId}/permissions
Content-Type: application/json
X-User-Id: <UUID del actor>

{ "permissions": ["MENTION_ROLES"] }
```

`Server.defaultPermissions` son los permisos que **todo miembro** del servidor
tiene sin necesidad de rol: el equivalente al rol `@everyone` de Discord. El
valor inicial de todo servidor es
`["VIEW_CHANNEL", "SEND_MESSAGES", "CONNECT_VOICE", "MENTION_ROLES"]`
(`DEFAULT_MEMBER_PERMISSIONS` en `src/modules/roles/permissions.ts`): por
defecto cualquier miembro puede ver y enviar en los canales y mencionar roles.
`MENTION_EVERYONE` (CA3) es **opt-in**: no viene en el default; se concede
agregándolo a `defaultPermissions` con este mismo `PUT` o asignándolo a un rol.
Owner y `ADMINISTRATOR` siempre pueden mencionar a todo el servidor.
`PIN_MESSAGES` (fijar y desfijar mensajes de un canal de texto, como en Discord)
también es **opt-in** y funciona igual: se concede en el default, a un rol o
como override de un canal de texto. Messaging lo exige para fijar y desfijar.
`MANAGE_EMOJIS` (cargar y eliminar emojis personalizados) y `MANAGE_MESSAGES`
(eliminar mensajes de cualquier miembro) **no** se aceptan acá (`400`), igual que
`ADMINISTRATOR` y `MANAGE_ROLES`: nunca se conceden a todos los miembros.
`MANAGE_MESSAGES` se da con un rol y se puede permitir o denegar por rol como override
de un canal de texto; owner y `ADMINISTRATOR` lo tienen implícito y ningún rol existente
lo recibe al desplegar. Messaging lo exige para eliminar mensajes ajenos; no permite
editarlos. En el chat de un canal de voz vale el permiso del rol, sin override por canal.
Sin `VIEW_CHANNEL` en esta base, un miembro sin roles no puede abrir canales
(check-membership responde `allowed: false`).

`GET` devuelve `200 { serverId, permissions, canManage, actorPermissions }` y lo
puede consultar cualquier miembro (no-miembro `403`, servidor inexistente `404`).
`canManage` es `true` para el owner y para un miembro con `ADMINISTRATOR` en sus
permisos base; la UI lo usa para habilitar el toggle sin adivinar.
`actorPermissions` son los permisos efectivos del actor (defaults ∪ roles, todo
el catálogo para owner/`ADMINISTRATOR`): el autocompletado ofrece `@everyone`
solo si incluye `MENTION_EVERYONE`. `PUT` reemplaza el
conjunto completo con las mismas reglas de body que
`PUT /servers/{serverId}/roles/{roleId}/permissions` (`[]` válido, duplicados
normalizados, salida ordenada, permiso desconocido `400`) y exige owner o
`ADMINISTRATOR` mediante un rol asignado a su Membership real (`403` si no). Devuelve
`200 { serverId, permissions, canManage: true, actorPermissions }`; quien puede
editar es owner o `ADMINISTRATOR`, así que `actorPermissions` trae todo el
catálogo.

Los defaults admiten todos los permisos conocidos **excepto ADMINISTRATOR y MANAGE_ROLES**.
CREATE_INVITES es válido como default, pero no se agrega automáticamente a servidores.
El PUT rechaza los dos permisos administrativos con `400 Problem Details`, sin transformar el request.
Ni los defaults ni los overrides conceden autoridad administrativa: solo el
owner inherente o ADMINISTRATOR de un rol asignado al miembro real. PostgreSQL
impide guardar ADMINISTRATOR o MANAGE_ROLES en defaults incluso mediante SQL directo.
La migración histórica elimina solo ese permiso de defaults y conserva los demás.

### Capacidades de servidor: MANAGE_ROLES y CREATE_INVITES

| Permiso        | Roles | Defaults | Overrides TEXT/VOICE |
| -------------- | ----- | -------- | -------------------- |
| ADMINISTRATOR  | Sí    | No       | No                   |
| MANAGE_ROLES   | Sí    | No       | No                   |
| CREATE_INVITES | Sí    | Sí       | No                   |

MANAGE_ROLES solo autoriza gestión de roles con límites de jerarquía y concesión.
No administra defaults ni overrides, no satisface VIEW_CHANNEL, no equivale a
ADMINISTRATOR ni otorga todos los permisos. CREATE_INVITES solo autoriza creación.
Ambos aparecen como permisos base en check-membership si el miembro los posee,
pero no pueden configurarse en un canal. Se mantiene la resolución jerárquica
por primera regla explícita y el bypass exclusivo de owner/ADMINISTRATOR.

La migración `20261022000000_manage_roles_create_invites` amplía Role_permissions_valid,
agrega Server_defaultPermissions_valid (conservando no_administrator) y limita los
CHECKs de catálogo de overrides a capacidades de canal. Mantiene channelType,
CHECK por tipo, disjunción ALLOW/DENY, FKs compuestas, cascades y unicidad diferida
de posiciones. No reescribe permisos ni asignaciones históricos. Si había defaults
desconocidos persistidos por SQL, falla la validación para revisión, sin borrarlos.
El helper serializable también reintenta los conflictos de SQL raw envueltos como
Prisma P2010 (SQLSTATE 40001/40P01 o TransactionWriteConflict del adaptador), además
de P2034. No reintenta errores de validación, unicidad ni SQL arbitrario.

Los permisos base de un miembro son `defaultPermissions ∪ permisos de sus
roles` (y todo el catálogo para el owner o un `ADMINISTRATOR`). Por eso:

- quitar `MENTION_ROLES` del default le revoca la mención a roles a todos los
  miembros que no la tengan además por un rol;
- volver a agregarlo (o dárselo a un rol) la habilita otra vez;
- `MENTION_EVERYONE` funciona igual pero arranca apagado: agregarlo al default
  habilita `@everyone` para todos los miembros; quitarlo lo restringe al owner,
  a los `ADMINISTRATOR` y a quien lo tenga por un rol.

Check-membership y la resolución de menciones usan la misma composición. Estos
endpoints no emiten eventos Outbox ni invalidan sesiones/cachés.

## Listado público de canales visibles y permisos efectivos

```http
GET /servers/{serverId}/channels
```

Devuelve un **array** (sin envelope nuevo) que conserva los campos de Channel y
agrega `effectivePermissions: string[]`. Incluye exclusivamente canales para los
que el actor autenticado tiene VIEW_CHANNEL efectivo. Por ejemplo, un canal
visible de solo lectura:

```json
[
  {
    "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "serverId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    "name": "anuncios",
    "type": "TEXT",
    "topic": "Novedades del servidor",
    "categoryId": null,
    "position": 2,
    "createdAt": "2026-10-23T12:00:00.000Z",
    "effectivePermissions": ["VIEW_CHANNEL"]
  }
]
```

- La identidad se obtiene del `X-User-Id` suministrado por el Gateway después de
  autenticar al usuario, igual que en los demás endpoints públicos. Servers valida
  el UUID; no verifica un JWT adicional. Un `userId` en query no cambia al actor.
- Sin identidad válida: 401; no miembro (incluidos baneados cuya Membership se
  elimina al banear): 403; servidor inexistente: 404; suspendido: 403. Owner no
  requiere Membership. Un miembro sin canales visibles recibe `200 []`.
- `effectivePermissions` coincide con `permissions` del check-membership interno
  para el mismo actor y canal: defaults válidos ∪ roles, después overrides
  jerárquicos. La primera regla explícita del rol de mayor posición gana; INHERIT
  continúa al siguiente. **No se vuelve a ALLOW-siempre-gana**: un DENY superior
  vence a un ALLOW inferior. Owner y ADMINISTRATOR por rol reciben todo el catálogo.
- La visibilidad depende solo de VIEW_CHANNEL; SEND_MESSAGES no es obligatorio
  para listar/leer un canal. Los clientes deben comprobar SEND_MESSAGES para
  publicación y usar también `type` para distinguir TEXT/VOICE. Este array contiene
  permisos efectivos completos, no solamente los configurables como overrides.
- Conserva orden por categoryId (null primero), posición e ID. Las posiciones son
  las persistidas: al ocultar canales no se renumeran y pueden verse huecos.
  No expone nombres, temas, IDs ni overrides de canales ocultos en este endpoint.
- Lecturas agrupadas de canales, Membership/roles y overrides aplicables. Una sola
  transacción serializable mantiene un snapshot consistente; no hay consultas por
  cada canal. El bypass no necesita leer overrides. No hay escrituras ni eventos.
- `Cache-Control: private, no-store`. Es un snapshot de la consulta, no una
  suscripción: los clientes deben refrescar al recuperar foco, tras cambios de
  permisos y después de un 403. No se introduce invalidación distribuida de sockets.

### Compatibilidad y adaptación de clientes

Web/Core y Mobile pueden seguir consumiendo el mismo array y campos de navegación.
Para reflejar autorización deben tipar `effectivePermissions`, bloquear envío y
reintentos cuando falte SEND_MESSAGES, y validar la selección/URL contra este
listado una vez cargado correctamente. Un error de red no equivale a `[]` ni a una
concesión. Si un canal activo desaparece del snapshot, deben retirar su historial
y volver al servidor. No deben consultar el endpoint interno ni repetir su lógica.

POST/PATCH de canales mantienen sus respuestas Channel actuales (sin este campo
derivado); refrescar el listado tras mutaciones para obtener permisos. PATCH y
reordenamiento de canales admiten al owner o a un miembro real con ADMINISTRATOR
asignado por rol; creación, borrado y operaciones de categorías siguen siendo
owner-only. Las categorías y sus operaciones no cambian. Messaging Search ya
consulta este listado con la identidad del actor y tolera campos adicionales;
el subconjunto filtrado es compatible con sus comprobaciones posteriores.

Los borrados administrativos/staff obtienen todos los canales mediante repositorios
internos y no se filtran por este contrato. No se crea un `includeHidden` público
ni un nuevo endpoint administrativo porque los consumidores actuales no lo necesitan.

## Endpoint interno de membresía

Endpoint implementado para la integración con Messaging:

```http
GET /internal/channels/{channelId}/membership?userId={userId}
```

Respuesta permitida:

```json
{
  "allowed": true,
  "serverId": "11111111-1111-4111-8111-111111111111",
  "channelType": "VOICE",
  "permissions": ["VIEW_CHANNEL", "SEND_MESSAGES", "CONNECT_VOICE"],
  "blockedWords": ["spoiler"]
}
```

`blockedWords` son las [palabras prohibidas](#palabras-prohibidas-de-un-servidor)
del servidor del canal, tal como están guardadas. Viaja acá porque Messaging ya
consulta este endpoint en cada envío: no hace falta otra llamada ni caché para
que un cambio de la lista aplique al siguiente mensaje. Es `[]` cuando `allowed`
es `false` (no miembro, sin `VIEW_CHANNEL` o servidor suspendido) y cuando el
servidor no tiene palabras cargadas. Es un campo aditivo: Voice lo ignora.

En un hilo (`channelType: "THREAD"`) la respuesta suma `parentChannelId`, el canal
del que salió (también aditivo: no aparece fuera de un hilo). Messaging lo reenvía en
`message.created` para que Notifications le aplique al hilo las preferencias de
notificación de su canal.

Devuelve permisos efectivos reales leyendo ownership, Membership, MembershipRole
y Role.permissions, más ChannelRolePermission de los roles asignados para el
canal concreto, dentro de la misma transacción serializable. Incluye siempre
`serverId` y `channelType` (`TEXT` | `VOICE`) del canal consultado.

- Owner: todos los permisos del catálogo, aun sin Membership.
- Miembro con ADMINISTRATOR en cualquiera de sus roles: todo el catálogo.
- Miembro común: unión de defaults y roles, con la primera regla explícita por permiso según jerarquía del canal.
- Miembro sin roles: hereda `Server.defaultPermissions`.
- Usuario sin Membership y que no sea owner: `permissions: []`.
- Servidor **suspendido**: `allowed: false` y `permissions: []`, aun para
  miembros y owner. Se mantiene `200` (y no `403` u otro código) porque Messaging
  y Voice solo interpretan `200`/`403` como decisión de acceso y cualquier otro
  código lo tratan como falla del servicio.

`allowed` significa exactamente `permissions.includes('VIEW_CHANNEL')`. Por ejemplo,
`permissions: ['SEND_MESSAGES']` devuelve `allowed: false`, conservando ese permiso
en la respuesta. Los defaults solo se aplican a miembros reales. Si están vacíos,
un miembro sin roles recibe `[]`. No se implementa un rol especial @everyone.
Los permisos base siguen siendo globales: no se filtra SEND_MESSAGES ni
CONNECT_VOICE del resultado según el tipo de canal.

Los helpers puros `roles/effective-permissions.ts` y
`roles/effective-channel-permissions.ts` reutilizan unionRolePermissions y
ALL_PERMISSIONS derivado de VALID_PERMISSIONS. Las queries
de ChannelsRepository se acotan por serverId y userId y filtran roles del mismo
servidor. No consulta Users ni usa caché: `Cache-Control: private, no-store`.
Editar Role.permissions o quitar una asignación se refleja en el siguiente check
sin copiar permisos a Membership/MembershipRole ni producir eventos Outbox.

La forma del contrato v2 no cambia, pero sí su semántica: antes Membership bastaba
para allowed=true; ahora se requiere VIEW_CHANNEL después de aplicar overrides
Role+Channel. No hay overrides por categoría ni usuario. Los GET públicos de canales/categorías
conservan sus reglas de pertenencia actuales; filtrarlos por permisos es otro alcance.
No se invalidan sesiones existentes ni se garantiza autorización futura.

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
Además, cada consumidor deberá exigir el permiso de su operación: SEND_MESSAGES
para enviar; para voz, allowed=true, channelType=VOICE y CONNECT_VOICE. Esta US
no modifica Messaging ni Voice ni confirma que ya hagan esas comprobaciones.

**Aislamiento temporal (timeout).** Mientras el usuario esté aislado, la respuesta
deja de traer `SEND_MESSAGES`, `MENTION_ROLES`, `MENTION_EVERYONE` y
`PIN_MESSAGES`, y agrega
`timedOutUntil`, el fin del aislamiento en ISO 8601 UTC. El campo es aditivo y
solo aparece si hay un aislamiento vigente; ausente quiere decir "no aislado".
Para el owner nunca aparece.

- `VIEW_CHANNEL`, `CONNECT_VOICE` y `MANAGE_MESSAGES` se conservan.
- Voice no debe dejar publicar audio si viene `timedOutUntil`, porque el
  catálogo no tiene un permiso de "hablar".
- Messaging ya rechaza el envío por la falta de `SEND_MESSAGES` y puede usar
  `timedOutUntil` para un error específico.

## Endpoint interno de visibilidad en lote

Para Notifications (preferencias de notificación, #64/#65): antes de avisar de un
mensaje pregunta qué destinatarios pueden ver el canal, en una sola llamada.

```http
POST /internal/channels/{channelId}/visibility
Content-Type: application/json

{ "userIds": ["44444444-4444-4444-8444-444444444444", "55555555-5555-4555-8555-555555555555"] }
```

```json
{
  "channelId": "33333333-3333-4333-8333-333333333333",
  "serverId": "11111111-1111-4111-8111-111111111111",
  "visibleUserIds": ["44444444-4444-4444-8444-444444444444"]
}
```

Mismas reglas que `/membership`, por usuario: owner y ADMINISTRATOR ven todo, sin
Membership no se ve, y con el servidor suspendido nadie lo ve (`200` con
`visibleUserIds: []`). `visibleUserIds` es el subconjunto de los pedidos con
VIEW_CHANNEL, deduplicado, en minúscula y en el orden pedido. Lee las memberships
con sus roles en una query y los overrides del canal para la unión de roles en
otra, dentro de una transacción serializable.

`userIds` admite hasta 400 UUID (lo que entra en el límite de 16 KiB del body);
el caller parte en lotes. Como el resto de `/internal/*`, exige `x-internal-token`
si `INTERNAL_SERVICE_TOKEN` está definido.

- `400`: `channelId` o body inválidos (campos desconocidos, ids no UUID, más de 400).
- `401`: `x-internal-token` ausente o inválido.
- `404`: canal o servidor inexistente (Notifications lo toma como "nadie lo ve").
- `405`: método distinto de POST, con `Allow: POST`.
- `413` / `415`: body mayor a 16 KiB o sin `application/json`.

**Autenticación pendiente:** todavía no se autentica al servicio llamante. El
prefijo `/internal` no impone aislamiento por sí solo. Este endpoint debe
restringirse mediante la red interna y excluirse del Gateway público; antes de
exponerlo fuera de ese entorno debe acordarse autenticación entre servicios.
Messaging debe obtener `userId` de su identidad verificada, nunca del usuario
arbitrario enviado por el cliente. El contrato debe coordinarse y versionarse
en `discordia-docs` con los consumidores.

La llamada es síncrona porque se necesita una respuesta inmediata antes de habilitar la conexión realtime.

## Endpoint interno de canales visibles de un usuario

Para Notifications (H-06): los no leídos (`GET /read-states`) y el historial de
menciones no tienen que incluir canales que el usuario no puede ver. Es el endpoint
de visibilidad al revés: un usuario y muchos canales, en una sola llamada.

```http
POST /internal/users/{userId}/visible-channels
Content-Type: application/json

{ "channelIds": ["33333333-3333-4333-8333-333333333333", "66666666-6666-4666-8666-666666666666"] }
```

```json
{
  "userId": "44444444-4444-4444-8444-444444444444",
  "visibleChannelIds": ["33333333-3333-4333-8333-333333333333"]
}
```

Mismas reglas que `/internal/channels/{channelId}/visibility`, por canal: owner y
ADMINISTRATOR ven todo, sin Membership no se ve, con el servidor suspendido no se ve,
y **un hilo se ve si se ve su canal padre** (hereda sus overrides). Los canales pueden
ser de varios servidores. `visibleChannelIds` es el subconjunto de los pedidos con
VIEW_CHANNEL, deduplicado, en minúscula y en el orden pedido; un canal que no existe
no aparece (no es un error). Lee los canales (y los padres de los hilos) en bloque y,
por servidor, la membership con sus roles y los overrides de esos canales.

`channelIds` admite hasta 400 UUID; el caller parte en lotes. Como el resto de
`/internal/*`, exige `x-internal-token` si `INTERNAL_SERVICE_TOKEN` está definido, y
no se expone en el Gateway.

- `400`: `userId` o body inválidos (campos desconocidos, ids no UUID, más de 400).
- `401`: `x-internal-token` ausente o inválido.
- `405`: método distinto de POST, con `Allow: POST`.
- `413` / `415`: body mayor a 16 KiB o sin `application/json`.

## Channel permissions por rol

```http
GET /servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}
PUT /servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}
DELETE /servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}
```

Solo el owner o un miembro real con ADMINISTRATOR mediante **roles asignados** puede
consultar/configurar/resetear overrides. Esta autoridad no depende de permisos
concedidos por overrides. La identidad es X-User-Id/getUserId.
GET y PUT devuelven `200` con `{ channelId, roleId, allow, deny }`.
DELETE devuelve `204` sin body y es idempotente; si faltan servidor/canal/rol
continúa respondiendo `404`. La configuración es sparse: crear un canal no crea
filas. GET sin override devuelve allow=[] y deny=[] sin persistir. Ausencia de fila
significa INHERIT. Un PUT vacío puede persistir una fila equivalente a INHERIT.

PUT reemplaza completamente ambos arrays, que son obligatorios:

```json
{ "allow": ["VIEW_CHANNEL"], "deny": ["SEND_MESSAGES"] }
```

Acepta [] y strings exactos del catálogo central aplicables al tipo de canal:

- TEXT: VIEW_CHANNEL, SEND_MESSAGES, MENTION_ROLES, MENTION_EVERYONE, PIN_MESSAGES,
  MANAGE_MESSAGES.
- VOICE: VIEW_CHANNEL, CONNECT_VOICE.
- ADMINISTRATOR no es configurable en ningún canal.

Requests incompatibles devuelven `400`, nunca se convierten automáticamente. Normaliza
duplicados y ordena; rechaza intersección allow/deny y campos extra con `400`.
UUID inválido también devuelve `400`, identidad ausente `401`, actor sin autoridad
`403`, recursos inexistentes o de otro servidor `404`. Otros métodos: `405` y
`Allow: GET, PUT, DELETE`. PUT usa los `413`/`415` de JSON existentes; fallos
inesperados usan `500` genérico y cambios de FK el `409` existente. Todos usan
Problem Details. Validaciones y mutación se hacen en una transacción serializable.

El algoritmo para cada consulta check-membership es:

1. Owner obtiene ALL_PERMISSIONS directamente.
2. Leer Membership y roles del mismo servidor. Sin Membership: []; sin roles hereda defaults.
3. Unir defaults y Role.permissions. Si los roles asignados contienen ADMINISTRATOR, obtener todo el
   catálogo sin aplicar overrides (un DENY nunca bloquea ese bypass).
4. Para los demás, leer únicamente overrides del canal y roles asignados.
5. Ordenar overrides por Role.position DESC. Para cada permiso, usar la primera regla explícita ALLOW o DENY; INHERIT continúa hacia roles inferiores. Sin regla se conserva la base.
6. Devolver strings únicos ordenados y allowed = permissions.includes(VIEW_CHANNEL).

Esto reemplaza deliberadamente la semántica anterior de ALLOW-siempre-gana.
Por ejemplo, Moderador (position 5) DENY SEND_MESSAGES vence a Miembro (position 2)
ALLOW SEND_MESSAGES. Si Moderador hereda ese permiso, se aplica el ALLOW inferior.
Permisos no mencionados conservan la base y el orden incidental de SQL no influye.
Los overrides de un canal no afectan otro. No se filtra por TEXT/VOICE ni se quitan
SEND_MESSAGES/CONNECT_VOICE cuando falta VIEW_CHANNEL: el consumidor debe comprobar
allowed además del permiso específico y channelType cuando corresponda.

ADMINISTRATOR está en el catálogo global para roles, pero está prohibido en
defaults y en allow/deny. El bypass del miembro requiere ese permiso desde un
rol asignado; nunca desde defaults. El owner conserva autoridad inherente.

`ChannelRolePermission` tiene PK (channelId, roleId), serverId, channelType interno,
allow TEXT[] y deny TEXT[]. La FK compuesta hacia Channel(id, serverId, type)
garantiza que el tipo redundante coincida con el canal. Se conserva la FK hacia
Role(id, serverId), ambas con cascade. Índices únicos compuestos en Channel y Role
permiten esas FKs sin cambiar sus IDs públicos. Esto impide cruces de servidor
incluso mediante SQL directo. CHECKs PostgreSQL validan catálogo e intersección;
no se expresan en Prisma y se mantienen en migraciones como Role_permissions_valid.
Un CHECK adicional limita los arrays según channelType. Un cambio de Channel.type
se propaga por ON UPDATE CASCADE y se rechaza atómicamente si dejaría overrides
incompatibles; también se protege SQL concurrente. No se usan triggers ni locks
manuales. El cliente nunca envía channelType en el PUT.
Al ampliar el catálogo habrá que actualizar estos CHECKs además del de Role y
los helpers centrales. Role.permissions mantiene el catálogo global completo.
Eliminar Role o Channel limpia sus overrides automáticamente; resetear uno no
elimina roles, canales ni configuraciones de otras parejas.

Cambiar la base o asignar/quitar roles se refleja en el siguiente check sin cache,
sin copiar permisos y sin reescribir overrides. No hay eventos Outbox ni
invalidación de sesiones abiertas. Categorías, usuarios específicos, @everyone,
rol por defecto y frontend no se implementan aquí. Messaging y Voice conservan
su integración actual y deben comprobar cada permiso relevante.

### Listado agregado para administración

El GET incluye ahora `version`, inicial 0. Para guardar varios roles con control
optimista existe `PUT .../permissions/batch`; ver el [contrato batch](channel-permissions-batch.md).
PUT/DELETE individuales conservan sus respuestas y actualizan internamente la
misma versión cuando cambia la configuración persistida.

`GET /servers/{serverId}/channels/{channelId}/permissions` requiere la misma
autoridad owner/administrador por rol y devuelve `200`:

```json
{
  "channelId": "uuid",
  "channelType": "TEXT",
  "version": 0,
  "availablePermissions": [
    "VIEW_CHANNEL",
    "SEND_MESSAGES",
    "MENTION_ROLES",
    "MENTION_EVERYONE",
    "PIN_MESSAGES",
    "MANAGE_MESSAGES"
  ],
  "data": [
    {
      "channelId": "uuid",
      "roleId": "uuid",
      "name": "Miembro",
      "position": 0,
      "configured": false,
      "allow": [],
      "deny": []
    }
  ]
}
```

Incluye todos los roles del servidor, con orden actual position **DESC** e id
**ASC**, coherente con la jerarquía usada en el cálculo. Sin roles, data=[].
configured=false significa ausencia de fila; true identifica una configuración
explícita, incluso si ambos arrays están vacíos. No crea ni modifica datos y no
expone el channelType redundante por rol. Permite la vista simple y la avanzada
sin requests por cada rol. Errores Problem Details: 400/401/403/404/500; método
no soportado, 405 con Allow: GET. Se conserva el GET individual por rol.

### Limpieza histórica e integridad

La migración `20261020000000_scope_channel_and_default_permissions` es posterior
a las de menciones/defaults; no las modifica. Quita ADMINISTRATOR de defaults
sin eliminar otros permisos. En overrides TEXT mantiene menciones; en VOICE las
elimina. En ambos elimina ADMINISTRATOR.

Convierte CONNECT_VOICE→SEND_MESSAGES en TEXT y SEND_MESSAGES→CONNECT_VOICE en
VOICE solo si el compatible no existe en **ninguna** lista. Si ya existe, su
estado ALLOW/DENY prevalece y se descarta el incompatible. Se conserva el estado
de las conversiones, el orden de primera aparición y las filas vacías; se
normalizan duplicados sin introducir intersecciones. Role.permissions,
MembershipRole y memberships no se modifican.

Esta conversión es exclusiva de datos históricos, no una equivalencia funcional
entre permisos. Requests nuevos incompatibles se rechazan con 400. El CHECK de
defaults prohíbe ADMINISTRATOR; las FKs compuestas y CHECKs de canal garantizan
tipo, catálogo, disjunción y mismo servidor incluso mediante SQL directo.

## Endpoint interno de validación de menciones

Endpoint para la integración con Messaging (US de menciones — CA1 usuarios y CA2
roles):

```http
GET /internal/servers/{serverId}/mentions?userIds={csv}&roleIds={csv}&everyone=true
X-User-Id: <UUID del autor>        # opcional; necesario para roles y @everyone
```

Respuesta permitida:

```json
{
  "userIds": ["11111111-1111-4111-8111-111111111111"],
  "roleIds": ["77777777-7777-4777-8777-777777777777"],
  "everyone": false
}
```

- `userIds` (`<@userId>`): **intersección** entre los `userIds` pedidos y los
  miembros reales del servidor. Los ids que no son miembros (o no existen) se
  filtran. El owner también califica porque tiene su propia `Membership`.
- `roleIds` (`<@&roleId>`, CA2): roles **aceptados**. Un rol se acepta solo si
  pertenece al servidor y el actor (`X-User-Id`) tiene `MENTION_ROLES` en sus
  permisos base (`defaultPermissions ∪ roles`; el owner y los `ADMINISTRATOR`
  siempre). Los roles aceptados se **expanden a sus miembros**, que se suman a
  `userIds`.
- `everyone=true` (`@everyone`, CA3): se acepta solo si el actor tiene
  `MENTION_EVERYONE` (opt-in: owner/`ADMINISTRATOR` o un rol que lo conceda) y se
  **expande a todos los miembros del servidor**. La respuesta devuelve
  `everyone: true`; sin el permiso devuelve `everyone: false` y no expande nada.
- `userIds` devuelve primero los usuarios pedidos (en el orden pedido), después
  los miembros de los roles aceptados y por último los miembros agregados por
  `@everyone`, sin repetidos, con tope `MAX_RESOLVED_MENTION_USERS` (1000). El
  request acepta hasta `MAX_MENTION_IDS` (100) ids por parámetro.

`userIds`, `roleIds` y `everyone` son opcionales pero al menos uno debe venir.
Cada lista es una única cadena separada por comas de UUID, sin entradas vacías,
deduplicada y normalizada a minúsculas. `everyone`, si viene, debe valer
exactamente `true`; su ausencia equivale a `false` y cualquier otro valor es
`400`.

**Fail-soft (nunca 403):** sin `X-User-Id`, con un actor que no es miembro, sin
el permiso correspondiente o con roles de otro servidor, los roles y `@everyone`
simplemente no se aceptan ni se expanden (`roleIds: []`, `everyone: false`).
Messaging persiste el mensaje igual y el token queda como texto plano. Un
`X-User-Id` malformado se ignora (se trata como ausente).

Consulta la membresía actual sin caché, con `Cache-Control: private, no-store`.
`serverId` debe ser UUID.

Errores mediante las abstracciones HTTP compartidas y Problem Details:

- `400`: `serverId`, `userIds`, `roleIds`, `everyone` o query inválidos.
- `404`: servidor inexistente.
- `405`: método distinto de GET, con `Allow: GET`.
- `500`: error interno, sin exponer detalles de persistencia.

Messaging lo llama al enviar un mensaje para validar los tokens `<@userId>` y
`<@&roleId>` del `content` antes de publicarlos como `mentions` y
`mentionedRoles` (ver
`discordia-messaging/docs/contracts/mensajeria.contract.md`). La validación es
**fail-soft**: ante timeout o error, Messaging persiste el mensaje con `mentions`
y `mentionedRoles` vacíos en lugar de fallar el envío.

**Autenticación pendiente:** igual que el endpoint de membresía, todavía no se
autentica al servicio llamante; debe restringirse a la red interna y excluirse del
Gateway público. `x-user-id` es el autor del mensaje, no una identidad verificada
por este servicio.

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
    "iconUrl": "http://localhost:9000/discordia-media/server_icon/uuid.png",
    "ownerId": "uuid",
    "createdAt": "2026-09-16T12:00:00.000Z"
  }
}
```

En `server.created`, `iconUrl` también se incluye como `null` cuando el
servidor se crea sin ícono.

### `server.updated`

Se persiste en la misma transacción que un `PATCH /servers/{serverId}` que
cambió algo; nunca si la edición fue rechazada o no cambió ningún valor. Se
publica en `discordia.servers` con routing key `server.updated` y, como el
resto, con los campos también en la raíz del mensaje.

```json
{
  "eventId": "uuid",
  "type": "server.updated",
  "occurredAt": "2026-10-29T15:00:00.000Z",
  "payload": {
    "serverId": "uuid",
    "name": "Nuevo nombre",
    "iconUrl": "http://localhost:9000/discordia-media/server_icon/uuid.png",
    "bannerUrl": null,
    "changedFields": ["name", "iconUrl"],
    "updatedBy": "uuid",
    "updatedAt": "2026-10-29T15:00:00.000Z"
  }
}
```

- `changedFields`: los campos que cambió esta edición (subconjunto de
  `name`, `iconUrl`, `bannerUrl`, en ese orden).
- `name`, `iconUrl`, `bannerUrl`: valores vigentes después de la edición, no
  solo los cambiados. Así un consumidor aplica el evento más nuevo sin tener
  que combinar parches parciales.
- `updatedAt` (igual a `occurredAt`) es el `Server.updatedAt` guardado: crece
  con cada escritura del servidor y sirve para ordenar. Un consumidor debe
  descartar un evento cuyo `updatedAt` no sea posterior al último aplicado, y
  deduplicar por `eventId` (entrega al menos una vez).
- `updatedBy`: quien editó (owner o administrador).

No forma parte del set de avisos STOMP (`server.order.updated`): la
propagación en vivo a los clientes la hace `discordia-notifications` por la
room `server:{serverId}`. Mientras ningún consumidor tenga una cola enlazada a
`server.updated`, la publicación (`mandatory: true`) se difiere con backoff,
igual que cualquier evento sin ruta.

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

Se persiste una sola vez por abandono efectivo (`reason: "LEFT"`), por un ban
que elimina una Membership (`reason: "BANNED"`) o por expulsión (`reason: "KICKED"`). No se genera cuando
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
    "reason": "LEFT | BANNED | KICKED"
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
    "transferredAt": "2026-09-25T00:00:00.000Z",
    "requestedAt": "2026-09-24T00:00:00.000Z"
  }
}
```

`requestedAt` (cuándo se pidió) es nuevo: los eventos anteriores no lo traen.

### `ownership.transfer.requested`, `.rejected` y `.cancelled`

Todos llevan la transferencia completa (`transferId`, `serverId`,
`fromOwnerId`, `toUserId`, `requestedAt`), así un consumidor puede aplicarlos
fuera de orden. `occurredAt` es `requestedAt` en `requested` y `resolvedAt` en
los otros dos.

- `ownership.transfer.requested`: solo cuando la solicitud se crea de verdad.
- `ownership.transfer.rejected`: el destinatario la rechazó. Agrega `resolvedAt`.
- `ownership.transfer.cancelled`: agrega `resolvedAt` y `reason`: `OWNER` (la
  canceló el owner), `RECIPIENT_LEFT` (el destinatario abandonó el servidor),
  `RECIPIENT_KICKED` (fue expulsado) o `RECIPIENT_BANNED` (fue vetado). Uno por
  transferencia cancelada. Los consumidores deben tolerar valores nuevos de
  `reason`.

Borrar el servidor no publica `cancelled`: las transferencias se borran en
cascada y `server.deleted` alcanza para resolverlas.

```json
{
  "eventId": "uuid",
  "type": "ownership.transfer.cancelled",
  "occurredAt": "2026-09-25T00:05:00.000Z",
  "payload": {
    "transferId": "uuid",
    "serverId": "uuid",
    "fromOwnerId": "uuid",
    "toUserId": "uuid",
    "requestedAt": "2026-09-25T00:00:00.000Z",
    "resolvedAt": "2026-09-25T00:05:00.000Z",
    "reason": "OWNER | RECIPIENT_LEFT | RECIPIENT_KICKED | RECIPIENT_BANNED"
  }
}
```

Los consume discordia-notifications (cola `discordia-notifications.servers`), que
también bindea `ownership.transferred`.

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

### `report.created`

Se registra al crear un reporte. Solo ids: ni el motivo ni el texto del mensaje.
`reviewerIds` son quienes pueden revisar en ese momento (owner y miembros con un
permiso de `REPORT_REVIEW_PERMISSIONS`): notifications no conoce los roles y
reenvía el aviso a cada uno.

```json
{
  "reportId": "uuid",
  "serverId": "uuid",
  "targetType": "MESSAGE",
  "reviewerIds": ["uuid"],
  "createdAt": "2026-10-31T12:00:00.000Z"
}
```

### `report.resolved`

Se registra al cerrar un reporte, para que el resto de los moderadores lo saque
de su lista.

```json
{
  "reportId": "uuid",
  "serverId": "uuid",
  "status": "DISMISSED",
  "resolvedBy": "uuid",
  "reviewerIds": ["uuid"],
  "resolvedAt": "2026-10-31T13:00:00.000Z"
}
```

### `member.timeout.updated`

Se registra al aislar a un miembro, al reemplazar su aislamiento y al levantar
uno vigente (`until: null`). Levantar un aislamiento inexistente o vencido no
registra nada. Es un aviso de que algo cambió: voice, notifications y los
clientes vuelven a consultar los permisos (check-membership o la lista de
miembros) en vez de aplicar `until` a ciegas. `reason` nunca sale de Servers.

```json
{
  "serverId": "uuid",
  "userId": "uuid",
  "until": "2026-11-14T12:10:00.000Z"
}
```

### `member.timeout.expired`

Es diferido: se escribe al aislar con `nextRetryAt = until`. El relay solo toma
filas con `nextRetryAt` nulo o vencido, así que no se publica antes de tiempo
ni bloquea a los demás eventos. Tampoco cuenta como reintento, porque
`attempts` queda en 0 y el relay no tiene un tope de intentos. `occurredAt`
es `until`.

Puede llegar "viejo", por ejemplo de un aislamiento que se levantó o que se
reemplazó por uno más largo. Por eso no lleva `until`, y los consumidores tienen
que volver a consultar los permisos en vez de devolver capacidades a ciegas.

```json
{
  "serverId": "uuid",
  "userId": "uuid"
}
```

Como el publisher usa `mandatory`, hasta que voice o notifications bindeen
estas routing keys al exchange `discordia.servers`, los dos eventos quedan
reintentándose con backoff (como cualquier evento sin ruta), sin bloquear al
resto de la outbox.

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

Mensajes no están modelados en este repositorio. Roles se persisten desde SCRUM-25,
con asignación a miembros y unión de permisos de roles, aún sin integrarlos a la autorización. El publicador envía los
eventos al exchange topic durable `discordia.servers` (configurable mediante
`RABBITMQ_SERVERS_EXCHANGE`) usando el tipo como routing key. Espera publisher
confirms, usa mensajes persistentes y exige ruteo a una cola (`mandatory`).
Sin una cola suscripta, o ante error, reintenta con el mismo `eventId` y backoff
de hasta cinco minutos; `publishedAt` solo se escribe después de la confirmación.
La entrega es al menos una vez y puede ocurrir fuera de orden.

`channel.deleted` contiene `{ serverId, channelId, deletedBy, deletedAt, channelCreatedAt }`.
`channelCreatedAt` (ISO 8601) es aditivo: Messaging lo usa para acotar los buckets
mensuales que purga; los consumidores que no lo conocen lo ignoran. Se incluye
también al borrar un canal suelto (`DELETE /servers/{serverId}/channels/{channelId}`).
En el JSON de RabbitMQ los campos se incluyen tanto en `payload` como en la raíz,
compatibles con los consumidores existentes de Messaging. El envelope conserva
`eventId`, `type` y `occurredAt` (ISO 8601).

Después del commit, y fuera de la transacción, se borran los eventos **ya
publicados** del servidor (`server.created` guarda su nombre e ícono). Los
pendientes se conservan porque todavía tienen que salir. Va fuera de la
transacción `Serializable` porque el filtro por `payload` recorre la tabla y
tomaría un predicate lock sobre toda la outbox, chocando con los eventos de
cualquier otro servidor. Es best effort: si falla se loguea y el borrado ya
quedó confirmado.

Consumidores: Messaging purga físicamente los mensajes, el índice por id y las
reacciones de cada canal al consumir `channel.deleted` (ver su contrato); voice
cierra las salas, notifications cierra la proyección y emite `server.deleted`
al socket, y el realtime de servers cierra las suscripciones STOMP del servidor.
Es consistencia eventual: el 204 no espera esa limpieza remota.
El endpoint puede ser usado por Web y Mobile; este workspace solo contiene Web.

## Eliminación por el staff

```http
DELETE /staff/servers/{serverId}
Authorization: Bearer <access token con rol staff>
Content-Type: application/json

{ "reason": "Incumple los términos", "confirmationName": "Nombre exacto" }
```

Para servidores que incumplen los términos de la plataforma, sin depender de sus
administradores. La autenticación es la misma que la de suspensión: el servicio
verifica el JWT (firma, `type: access`, vencimiento, revocación en Redis y
`rol: staff`) antes de mirar el body. No confía en `X-User-Role`.

- Funciona esté el servidor activo o **suspendido** (es el paso natural después
  de investigarlo). El owner, en cambio, no puede borrar un servidor suspendido.
- `reason` es obligatorio (1 a 512 caracteres tras recortar espacios) y
  `confirmationName` debe ser el nombre exacto, como en el borrado del owner.
- En una transacción `Serializable` con retries: inserta la auditoría en
  `StaffServerDeletion`, borra canales y categorías y borra el servidor
  (membresías, invitaciones, bans, transferencias de ownership y suspensiones
  caen en cascada; los roles también lo harán cuando se integre `feat/rol`,
  porque `Role` y `MembershipRole` usan `ON DELETE CASCADE`). Agrega a la outbox
  los mismos eventos que el borrado del owner, con `deletedBy` = id del staff.
  El motivo **no** viaja en los eventos.
- Si cualquier paso falla se revierte todo, auditoría incluida.

Respuestas: `204` sin cuerpo; `400` UUID, motivo o nombre inválidos; `401` token
ausente, inválido, vencido o revocado; `403` sin rol staff; `404` servidor
inexistente (también al repetir el borrado); `405` con `Allow: DELETE`; `415`
sin `application/json`.

### Auditoría `StaffServerDeletion`

`{ id, serverId, serverName, ownerId, reason, deletedBy, deletedAt }`. **No tiene
FK a `Server`** a propósito: el servidor se borra físicamente y el registro tiene
que sobrevivirlo. Guarda solo lo necesario para identificar qué se borró (nombre y
owner), nada de su contenido. El historial de suspensiones se borra en cascada
con el servidor. Todavía no hay endpoint para consultarla.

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
