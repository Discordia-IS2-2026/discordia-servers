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
defaults o permisos globales. Futuros escritores/cascades deberán respetar o
ampliar este protocolo. Se rechaza el agotamiento del contador antes de overflow.
