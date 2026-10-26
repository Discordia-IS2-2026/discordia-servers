# Esqueleto de la API

La API utiliza HTTP nativo de Node.js, TypeScript y Prisma.

```text
src/
  index.ts                # Arranque, escucha y cierre del servidor
  app.ts                  # Creación del servidor HTTP, sin abrir el puerto
  config/                 # Configuración de entorno
  docs/                   # Contrato OpenAPI y rutas de Swagger UI
  http/                   # JSON, errores HTTP e identidad temporal
  infra/database/         # Cliente Prisma compartido
  logging/                # Logger
  modules/
    channels/
      index.ts            # Composition root de canales
                          # Overrides Role+Channel, lectura y configuración
    categories/          # Creación y listado de categorías con DTOs y autorización
    roles/                # Gestión jerárquica owner/ADMINISTRATOR/MANAGE_ROLES
                          # Cálculo puro de permisos efectivos para check-membership
    outbox/               # Eventos, repositorio transaccional, worker y publicador RabbitMQ
    invitations/          # Creación, revocación, validez y autorización temporal de invitaciones
    memberships/          # Listado paginado, abandono idempotente y eventos de outbox
    servers/              # Controller, service, repository, DTOs y composition root
prisma/
  schema.prisma           # Modelos y relaciones
  migrations/             # Cambios versionados de PostgreSQL
test/
  channels.test.ts        # Contrato HTTP con base simulada
  docs.test.ts            # Disponibilidad de OpenAPI y Swagger
  integration/            # Pruebas con PostgreSQL real
```

Los módulos reutilizan los tipos generados por Prisma para evitar duplicar
los modelos de persistencia. Los servicios de servidores y canales devuelven
DTOs de respuesta explícitos, con fechas serializadas a ISO 8601 y únicamente
los campos del contrato público. `app.ts` conecta las rutas HTTP con los casos de uso, los helpers
de `src/http/` y el cliente compartido de Prisma.

Además de `GET /livez` y `GET /readyz`, están implementados `POST /servers`,
`GET /servers/:serverId/categories`, `POST /servers/:serverId/categories`,
`POST /servers/:serverId/roles`,
`GET /servers/:serverId/roles`, `GET/PUT /servers/:serverId/permissions`,
`PUT /servers/:serverId/default-role` (owner-only; asignación en futuros joins),
`GET /servers/:serverId/roles/:roleId/members` (asignaciones directas paginadas y total),
`DELETE /servers/:serverId/roles/:roleId` (cascades, compactación y versiones de overrides; protege el predeterminado),
`PUT /servers/:serverId/roles/:roleId/permissions`,
`PUT /servers/:serverId/members/:membershipId/roles/:roleId`,
`DELETE /servers/:serverId/members/:membershipId/roles/:roleId`,
`GET /internal/channels/:channelId/membership?userId=:userId`,
`POST /internal/channels/:channelId/visibility`,
`GET /servers/me`, `GET /servers/:serverId/members`, `GET /invites/:code`,
`POST /servers/:serverId/channels`, `GET /servers/:serverId/channels`,
`PATCH /servers/:serverId/channels/:channelId`,
`DELETE /servers/:serverId/channels/:channelId`, `POST /servers/:serverId/invites`,
`DELETE /servers/:serverId/invites/:invitationId`,
`DELETE /servers/:serverId/members/me` y `POST /invites/:code/join`.
Sus contratos están documentados en
[servers-api.md](contracts/servers-api.md) y [channels-api.md](contracts/channels-api.md).

La creación de canales valida el nombre, tipo, categoría y posición. Solo el
owner puede crear canales. Los nombres son únicos dentro del mismo servidor y
categoría, distinguiendo mayúsculas y minúsculas. La creación y el
desplazamiento de posiciones se realizan en una transacción.

## Documentación de la API

La administración de overrides por rol conserva GET/PUT/DELETE individuales y
agrega GET `/servers/{serverId}/channels/{channelId}/permissions`, con todos los
roles y estado configured. El catálogo central define ámbitos: roles globales,
defaults sin ADMINISTRATOR, overrides TEXT con menciones y VOICE sin ellas.
Owner o ADMINISTRATOR mediante un rol de Membership real administra permisos;
los defaults nunca dan esa autoridad. Los helpers puros componen defaults y
roles y después overrides: por permiso gana la primera regla explícita del rol
de mayor position. INHERIT continúa hacia roles inferiores.
RolesService aplica restricciones jerárquicas a edición, asignaciones y reordenamiento;
la creación inserta debajo del actor no-owner sin cambiar el orden relativo existente.
MANAGE_ROLES solo permite gestionar roles y permisos dentro de su capacidad;
defaults y overrides siguen requiriendo owner/ADMINISTRATOR. La unicidad de posiciones
se difiere al commit. Invitaciones usa CREATE_INVITES en creación, con Membership
real para heredar defaults y revalidación transaccional; revocación conserva su
política temporal anterior y no se deriva de CREATE_INVITES.
La persistencia usa channelType interno, FK compuesta y CHECKs PostgreSQL.

La UI administrativa de roles consulta GET
`/servers/{serverId}/roles/management-context`, separado del listado de menciones
`GET /servers/{serverId}/roles`. RolesService reutiliza el mismo contexto de actor
y helpers de autorización de las mutaciones. Devuelve capacidades por rol,
permisos seleccionables/obligatorios y slots de reordenamiento; asignación sigue
necesitando validación del destinatario. Es lectura privada sin caché, con consultas
acotadas dentro de una transacción, sin escrituras, eventos ni nuevo schema.

El menú de un miembro consulta
`GET /servers/{serverId}/members/{membershipId}/roles`. Incluye todos los roles
ordenados, estado `assigned` y capacidades `canAssign`/`canRemove` para ese
destinatario, con códigos estables de indisponibilidad. Reutiliza la evaluación
de asignaciones de PUT/DELETE y las lecturas del módulo Roles, sin N+1, escrituras
ni migraciones. Owner y miembros pueden consultar; solo actores autorizados
reciben acciones habilitadas. No sustituye la revalidación de las mutaciones.

- Contrato de servidores: [servers-api.md](contracts/servers-api.md)
- Contrato de canales: [channels-api.md](contracts/channels-api.md)
- Swagger UI: [swagger.md](swagger.md)

Con la aplicación ejecutándose, la interfaz está disponible en `/docs` y el
documento OpenAPI en `/openapi.json`.

## Preparación

Con Node 24 activo y las variables de `.env.example` configuradas:

```bash
nvm use
npm install
npx prisma generate --config prisma7.config.ts
npx prisma migrate deploy --config prisma7.config.ts
npm run typecheck
npm run build
npm run dev
```

El esquema incluye `Channel` y `Category`, y su migración está versionada.
PostgreSQL debe estar disponible antes de aplicar las migraciones y ejecutar
los endpoints que consultan la base de datos.

La tabla única `OutboxEvent` conserva eventos de dominio en la misma
transacción que los cambios de negocio. Un relay publica los eventos pendientes
en RabbitMQ con confirmación y reintentos.

## Errores y logging HTTP

Un wrapper transversal convierte los errores controlados e inesperados a
Problem Details, traduce conflictos conocidos de persistencia y registra la
finalización de cada request. Los controllers solo validan, invocan el caso de
uso y escriben respuestas exitosas. El contrato se detalla en
[error-handling.md](error-handling.md).
