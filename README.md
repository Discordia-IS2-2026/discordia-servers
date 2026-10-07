# discordia-servers

## Actualización de canales y categorías en tiempo real

Servers publica `server.order.updated` mediante la outbox al guardar movimientos.
Cada instancia consume RabbitMQ en una cola exclusiva y envía el aviso por
Socket.IO a `server:{serverId}`. Las colas independientes permiten que todas las
instancias notifiquen a sus propios clientes. Se toleran eventos duplicados.

El endpoint WebSocket es `/servers/socket.io`, también a través del gateway.
Los clientes envían `query: { serverId, token }` y `auth: { token }`. El gateway
valida JWT y revocación; Servers verifica el JWT y la membresía en PostgreSQL.
`JWT_SECRET` debe coincidir con el de gateway/users. No se necesita abrir un chat.
Messaging continúa gestionando mensajes, reacciones y `channel.deleted`.

Web/Mobile recargan al recibir el aviso y al reconectar, sin consultas periódicas.
Si RabbitMQ se interrumpe, Servers restablece su consumidor y avisa a las
suscripciones activas para recuperar el estado. `membership.revoked` desconecta
al usuario del servidor correspondiente, y `server.deleted` cierra sus sockets.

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

Pruebas: `npm test`, `npm run test:integration` (PostgreSQL) y
`npm run test:messaging` (PostgreSQL + RabbitMQ; crea y elimina un schema aislado).
