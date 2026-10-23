# ADR-0005 — Batch de overrides con versión por canal

Estado: aceptado para esta implementación.

## Contexto

Un editor avanzado necesita persistir varios overrides de un canal sin commits
parciales ni sobrescritura inadvertida de otro editor. Existen clientes que usan
PUT/DELETE individuales sin versión.

## Decisión

Agregar Channel.permissionsVersion (Int, inicial 0, CHECK no negativo). Batch
exige expectedVersion, valida el conjunto y hace CAS sobre Channel dentro de
serializableTransaction. Un cambio de configuración consume una versión por
request; no-op no consume. Los individuales participan sin cambiar su contrato.
Un único snapshot agregado incluye datos y versión consistentes. El código
opcional de Problem Details distingue el conflicto optimista del conflicto FK.

## Alternativas

- Solo transacciones serializables: protegen la atomicidad, no un borrador leído
  antes de iniciar la transacción.
- Versión por override: permite mayor paralelismo pero complica reset/ausencia y
  la confirmación de todo el canal.
- ETag/If-Match: alternativa válida; se elige expectedVersion en JSON para este
  contrato batch sin exigir nuevos headers a clientes existentes.
- Triggers para todo SQL: cubren escritores externos/cascades, pero requieren
  coordinación para no consumir múltiples versiones por batch. Fuera de alcance.

## Consecuencias

Ediciones de roles distintos del mismo canal pueden entrar en conflicto: es
intencional. No hay deduplicación ni promesa de idempotencia de petición. Las
escrituras legacy siguen siendo last-write-wins pero invalidan batches viejos.
No hay outbox ni invalidez realtime. La versión no incluye cambios en jerarquía,
defaults o permisos globales. Se rechaza el agotamiento del contador antes de overflow.

### Eliminación de roles

DELETE de Role participa del protocolo: lee los canales con overrides del rol,
incrementa una vez cada uno y elimina el rol (cascades de MembershipRole y
ChannelRolePermission), todo dentro de serializableTransaction. Una fila de
override explícita vacía también cuenta. Canales sin override no consumen versión.
No se eliminan relaciones manualmente ni se agregan triggers. La lectura del
predicado y las escrituras quedan en el mismo snapshot: conflictos con batches,
nuevos overrides, asignaciones o jerarquía se resuelven con los retries existentes.
Se actualizan versiones antes de los overrides, como los escritores batch.
Un intento abortado revierte versiones, cascades y compactación conjuntamente.

El rol predeterminado se comprueba antes de escribir y la FK permanece como
defensa adicional. La compactación conserva el orden relativo y la unicidad
diferida (serverId, position); es una excepción numérica, no una autorización
para reordenar roles protegidos. No modifica los límites del endpoint de orden.

Después del commit, un batch antiguo sobre un canal afectado recibe el mismo
409 CHANNEL_PERMISSIONS_VERSION_CONFLICT. Un DELETE duplicado devuelve 404 y
no consume otra versión. Esto no agrega deduplicación de peticiones. La versión
no pretende describir toda la colección de roles: si el borrado no elimina
overrides, no aumenta; un batch que mencione ese rol inexistente recibe 404.
SQL directo y otros futuros escritores deben coordinar explícitamente versiones.

La autorización se evalúa sobre el snapshot serializable, y se relee al reintentar;
las operaciones concurrentes que confirman equivalen a un orden serial válido.
No se promete cancelar retrospectivamente una operación serializada antes de una
revocación concurrente. No hay bloqueos globales, I/O remoto ni eventos nuevos:
no existe contrato de role.deleted/invalidation acordado con consumidores.
Messaging y sesiones WebSocket activas requieren una integración posterior;
consultas nuevas de Servers sí reflejan la eliminación tras el commit.
