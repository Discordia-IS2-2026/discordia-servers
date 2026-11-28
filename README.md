# discordia-servers

## Registro de auditoría de moderación (CA1)

`GET /servers/:serverId/audit-log?limit=50&cursor=...` devuelve `{ data, nextCursor }`.
Cada acción incluye `id`, `action`, `actorId`, `userId`, `occurredAt`, `reason` y
`until`. Lista baneos, levantamientos de baneo, expulsiones, aislamientos y
levantamientos manuales, del más reciente al más antiguo. Conserva acciones sobre
antiguos miembros y usa el historial de expedientes; no necesita otra migración.
El cursor mantiene orden estable incluso cuando varias acciones comparten fecha.

Admite filtros combinables `action`, `actorId` y `userId` (afectado), más `order=desc`
(recientes, predeterminado) o `order=asc` (antiguos). `actorId=none` filtra los
registros sin responsable. Todos los filtros se aplican antes de paginar; al
cambiar filtros u orden, comenzar sin cursor. Valores desconocidos o duplicados
responden 400.
`GET /servers/:serverId/audit-log/participants` devuelve `{ actorIds, userIds }`
únicos de todo el historial de ese servidor, con los mismos permisos del registro.

La autorización se consulta en el servidor en cada petición: propietario o miembro
con un rol `ADMINISTRATOR`. Un usuario común o ajeno recibe 403. Un servidor
suspendido también rechaza esta consulta, como las otras funciones de moderación;
el staff puede seguir investigándolo mediante su expediente. El gateway ya enruta
`/servers` con JWT e identidad autenticada, sin nuevas rutas ni excepciones.

Validación: `npm test`, `npm run typecheck`, `npm run build` y
`npm run test:integration` (PostgreSQL local, esquemas aislados).

## Actualización de canales y categorías en tiempo real

Servers publica `server.order.updated` mediante la outbox al guardar movimientos.
Los avisos se publican directamente en el exchange topic `discordia.realtime`,
con routing key `server.<serverId>.order.updated`. Cada Web/Mobile crea su propia
cola temporal exclusiva y recibe una copia. Otros servidores no reciben el aviso.
Servers no consume estos eventos ni los reenvía por Socket.IO.

`GET /servers/:serverId/realtime` requiere un access JWT y membresía vigente y
entrega la suscripción autorizada, con una cola distinta por cliente. Web STOMP
conecta directamente al broker en `ws://localhost:15674/ws`. RabbitMQ delega
autenticación y permisos en los callbacks privados del puerto `RABBITMQ_AUTH_PORT`
(default 4022). El JWT debe coincidir con `JWT_SECRET` de gateway/users; Redis
comprueba revocación. El cliente solo puede leer su cola y vincularla a la clave
exacta de su servidor; no puede publicar eventos ni leer otras colas.

Antes de publicar un aviso, se cierran las conexiones que perdieron membresía,
vencieron o fueron revocadas, incluyendo conexiones con permisos cacheados en el
broker. Se usa `RABBITMQ_MANAGEMENT_URL` y las credenciales internas de
`RABBITMQ_URL`. Estas credenciales internas no se entregan al front.

Web/Mobile recuperan el estado por REST después de confirmar la suscripción, al
reconectar y al recibir el aviso, sin consultas periódicas de listas. Los avisos
son transitorios: no tener espectadores es válido (`mandatory: false`); abrir
el servidor siempre recupera el estado actual por REST. Se toleran duplicados.
Messaging conserva mensajes, reacciones y los eventos de eliminación de canales.

## Suspensión de servidores (staff)

`POST /staff/servers/:id/suspend` (con `reason` obligatorio), `POST
/staff/servers/:id/reactivate` y `GET /staff/servers/:id/suspensions`. Suspender
no borra nada: mientras dura, toda operación de miembros y owner sobre el
servidor responde 403 `server is suspended`, el check interno de membresía
responde `200 { allowed: false }` y se publican `server.suspended` /
`server.reactivated` para cortar WebSockets, voz y suscripciones abiertas.

Los endpoints `/staff/*` verifican el access token (`Authorization: Bearer`,
`JWT_SECRET`, revocación en Redis y `rol: staff`) como `discordia-users`; no
confían en `X-User-Role`. Contrato completo en
[`docs/contracts/servers-api.md`](docs/contracts/servers-api.md#suspensión-de-servidor).

## Eliminación de canales y servidores: integración con Messaging

Al borrar un canal se guarda `channel.deleted` en la misma transacción que elimina
el canal. Al borrar un servidor se capturan sus canales antes del borrado y se
guarda un `channel.deleted` por canal, además de `server.deleted`. La autorización
del owner y las confirmaciones HTTP existentes siguen vigentes.

El proceso `npm run dev` / `npm start` inicia el publicador de la outbox:

- Exchange topic durable: `RABBITMQ_SERVERS_EXCHANGE` (default `discordia.servers`).
- URL: `RABBITMQ_URL`. Debe apuntar al mismo broker que usa Messaging.
- Routing keys: el tipo de evento, por ejemplo `channel.deleted`.
- Mensajes persistentes con publisher confirms y `mandatory: true`.
- Si no hay una cola suscripta, hay un nack, timeout o caída del broker, el evento
  queda pendiente. Reintentos con backoff de 1 segundo hasta un máximo de 5 minutos.
- Los workers usan `FOR UPDATE SKIP LOCKED`; pueden correr varias réplicas.
- La entrega es al menos una vez, sin garantía de orden. El consumidor debe tolerar
  duplicados y registrar el éxito después de completar su operación.

Para desarrollo: `docker compose up -d` levanta PostgreSQL y RabbitMQ. Copiar
`.env.example` a `.env`, instalar dependencias con `npm ci`, generar Prisma con
`npm run prisma:generate`, aplicar migraciones con `npm run prisma:deploy` y arrancar
con `npm run dev`. Si ya hay un broker compartido, usar su URL en lugar de levantar
otro en el puerto 5672. Messaging debe usar el mismo exchange y declarar su cola
durable `discordia-messaging.channel-deleted` con binding `channel.deleted`.

El cuerpo mantiene el envelope `eventId/type/occurredAt/payload` y también expone
los campos del payload en la raíz para el consumidor actual de Messaging:

```json
{
  "eventId": "uuid-evento",
  "type": "channel.deleted",
  "occurredAt": "2026-09-23T12:00:00.000Z",
  "serverId": "uuid-servidor",
  "channelId": "uuid-canal",
  "deletedBy": "uuid-owner",
  "deletedAt": "2026-09-23T12:00:00.000Z",
  "payload": {
    "serverId": "uuid-servidor",
    "channelId": "uuid-canal",
    "deletedBy": "uuid-owner",
    "deletedAt": "2026-09-23T12:00:00.000Z"
  }
}
```

`server.deleted` conserva `{ serverId, deletedBy, deletedAt }`. Los eventos por
canal evitan que Messaging necesite consultar canales de un servidor ya eliminado.
No es necesario procesar `server.deleted` para recibir sus eliminaciones de canales.

**Alcance:** `204` confirma el borrado local y el registro durable de los eventos,
no la limpieza remota. `publishedAt` confirma aceptación por el broker y ruteo a
alguna cola, no procesamiento por Messaging. Su consumidor actual marca canales
como borrados; eliminar físicamente mensajes, índices y reacciones debe completarse
en ese servicio. Tampoco se implementan roles ni Mobile aquí.

Los eventos anteriores pendientes se publican al iniciar. Servidores/canales
borrados antes de este cambio no tienen sus nuevos `channel.deleted`: este cambio
no reconstruye identificadores históricos que ya no están en PostgreSQL.

`npm run test:e2e` ejecuta la aplicación compilada con PostgreSQL, Redis y
RabbitMQ Management reales. Requiere ejecutar `npm run build` y configurar
`JWT_SECRET`, `REDIS_URL`, `RABBITMQ_URL` y `RABBITMQ_MANAGEMENT_URL`, además de
`DATABASE_URL`. El job E2E de CI levanta esas dependencias y usa un secreto
exclusivo de pruebas.

Pruebas: `npm test`, `npm run test:integration` (PostgreSQL) y
`npm run test:messaging` (PostgreSQL + RabbitMQ; crea y elimina un schema aislado).
Los scripts de prueba cargan `test/setup-env.ts`, que define `MEDIA_PUBLIC_BASE_URL`
con la base local de media si no viene del entorno.

## Imágenes del servidor

`MEDIA_PUBLIC_BASE_URL` (obligatoria, se valida al arrancar) es la base de las URLs
públicas de discordia-media (su `STORAGE_PUBLIC_BASE_URL`). `iconUrl` y `bannerUrl`,
al crear o editar un servidor, solo se aceptan si empiezan con esa base; si no,
**400**. `null` sigue quitando la imagen.

`npm run test:realtime` prueba el stack real de gateway, Servers y RabbitMQ Web
STOMP. Requiere `JWT_SECRET` igual al del stack y `DATABASE_URL` apuntando a su
base de Servers. Se pueden configurar `REALTIME_TEST_API_URL` y
`REALTIME_TEST_BROKER_URL`. Crea dos servidores temporales y comprueba múltiples
clientes, aislamiento por servidor, rechazo de otras colas/comodines/publicación
y revocación de miembros. Elimina sus fixtures al finalizar.
