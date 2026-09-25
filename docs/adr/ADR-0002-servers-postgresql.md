# ADR 0002 — Persistencia de discordia-servers con PostgreSQL

- Estado: Aceptado
- Fecha: 2026-09-14
- Repos afectados: `discordia-servers`
- Relacionado con: descomposición de microservicios, RabbitMQ compartido, Transactional Outbox

## Contexto

`discordia-servers` es responsable de servidores, membresías, invitaciones, canales y categorías.

Las operaciones principales incluyen:

- crear un servidor;
- agregar al creador como owner y miembro;
- generar y consumir invitaciones;
- abandonar servidores;
- transferir ownership;
- crear canales por defecto.

Estas operaciones tienen relaciones fuertes entre entidades y varias requieren consistencia transaccional.

## Decisión

Se utilizará **PostgreSQL** como base de datos de `discordia-servers`.

El acceso desde Node.js + TypeScript se realizará inicialmente con **Prisma**, incluyendo migraciones de esquema.

Cada servicio es dueño exclusivo de su base de datos. `discordia-servers` no accede directamente a las bases de otros servicios.

Los identificadores de usuario se almacenan como referencias externas (`userId`), sin foreign keys hacia `discordia-users`.

Las operaciones multi-tabla que deban ser atómicas se ejecutarán dentro de transacciones PostgreSQL.

Ejemplo: crear servidor deberá crear de forma atómica:

- `Server`
- `Membership` del owner
- canales por defecto
- eventos de dominio en `OutboxEvent`

## Eventos

Los eventos destinados a otros microservicios se publicarán mediante RabbitMQ.

Para evitar perder eventos ante fallos parciales se utiliza **Transactional
Outbox**: el cambio de negocio y el registro del evento se persisten en la
misma transacción PostgreSQL. Una única tabla `OutboxEvent` almacena los
eventos de todos los agregados del servicio.

Cada registro distingue `occurredAt`, el momento del evento de dominio, de
`createdAt`, el momento en que PostgreSQL insertó la fila en la outbox.

La integración de eliminación de canales y servidores agrega un worker que
publica la outbox en RabbitMQ. Usa un exchange topic durable, mensajes
persistentes, publisher confirms y `mandatory` para detectar eventos sin ruta.
Los errores permanecen pendientes con backoff exponencial limitado a cinco
minutos. No hay descarte por cantidad de intentos ni DLQ en el publicador.

Cada publicación mantiene un bloqueo de fila `FOR UPDATE SKIP LOCKED` hasta
registrar su resultado. Esto permite réplicas concurrentes sin seleccionar
simultáneamente la misma fila. La espera al broker tiene un límite de diez
segundos y la transacción de treinta segundos. Un fallo después del confirm
y antes del commit puede duplicar la entrega: los consumidores deben deduplicar
por `eventId` después de completar sus efectos y tolerar eventos fuera de orden.

El borrado local y sus eventos son atómicos. El borrado de servidor emite
`server.deleted` y un `channel.deleted` por canal, capturando sus identificadores
antes de eliminarlos. La limpieza en Messaging es eventualmente consistente.

El deployment compartido de RabbitMQ corresponde a `discordia-infra`; este
servicio consume su URL y exchange por configuración. El Compose local incluye
un broker para desarrollo y pruebas.

## Alternativas descartadas

### Cassandra

No se eligió porque este dominio tiene relaciones, constraints y transacciones entre múltiples entidades. Cassandra es más adecuada para workloads orientados a consultas específicas y escritura distribuida.

### MongoDB

Es viable, pero PostgreSQL ofrece constraints, transacciones y modelado relacional más adecuados para memberships, ownership e invitaciones.

## Consecuencias

- Se obtiene consistencia fuerte dentro del dominio de servidores.
- Las relaciones y restricciones se expresan directamente en PostgreSQL.
- Los flujos entre microservicios siguen siendo eventualmente consistentes.
- Los consumidores de eventos deben ser idempotentes.
- Las migraciones del esquema forman parte del ciclo de desarrollo y CI.
