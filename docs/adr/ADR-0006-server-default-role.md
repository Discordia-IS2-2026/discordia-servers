# ADR-0006 — Rol predeterminado y asignación transaccional

Estado: aceptado para esta implementación.

## Contexto

El rol opcional de futuros miembros no es Server.defaultPermissions. Necesitamos
evitar asignaciones retroactivas y carreras entre configurar el rol, ingresar y
borrar recursos, sin crear un rol @everyone ni un dominio externo.

## Decisión

- Server.defaultRoleId nullable. Solo owner configura; no cambia asignaciones.
- FK SQL compuesta (defaultRoleId, Server.id) -> Role(id, serverId), NO ACTION.
  Rechaza roles ajenos y eliminar el seleccionado. NO ACTION permite borrar el
  Server completo con sus roles; RESTRICT podría bloquear el cascade intermedio.
- La relación compuesta se representa también en Prisma: `Server.defaultRole`
  y `Role.defaultForServers`, con el nombre de FK existente. La relación de
  pertenencia `Server.roles`/`Role.server` se distingue como `ServerRoles`.
- Solo `Server.id` utiliza `dbgenerated("(gen_random_uuid())::text")`. Conserva
  el tipo TEXT, UUID v4, IDs explícitos y todos los identificadores existentes.
  PostgreSQL genera el ID cuando el INSERT lo omite. El resto de los modelos
  conserva `uuid()`. No requiere extensiones en PostgreSQL 13+ (probado en 17).
- Join toma FOR SHARE en la fila de Server, asigna solo si crea Membership y
  confirma asignación/usos/outbox juntos en serializableTransaction. Se mantienen
  sus retries; una transacción reintentada no deja escrituras parciales.
- El UPDATE del predeterminado compite con FOR SHARE. Se conserva el valor hasta
  commit del join; si configura primero, el join usa el nuevo snapshot/reintenta.
  KEY SHARE no alcanza: sería compatible con un UPDATE no-clave de defaultRoleId.
- Un reingreso después de abandonar es una nueva Membership: recibe el rol vigente.
  Un join idempotente nunca repara ni reemplaza asignaciones existentes.
- Bootstrap de Server inicia sin rol; unban/ownership no crean Membership.

## Alternativas y consecuencias

La primera solución dejó la FK solo en SQL para evitar una regresión de creación
de Server. Se descartó: `migrate diff` sobre PostgreSQL temporal confirmó que
Prisma proponía `ALTER TABLE "Server" DROP CONSTRAINT "Server_defaultRoleId_id_fkey"`.
No era drift de datos: faltaba representar una relación que Prisma sí soporta.

Con Prisma 7.10 y `@default(uuid())`, al compartir `Server.id` con esa relación
opcional, `server.create` omitió la columna ID en el INSERT. `uuid()` es un default
del cliente, no de PostgreSQL; por eso la base respondió NOT NULL. Se reprodujo
el INSERT en los logs de PostgreSQL. El comportamiento observado es una limitación
de esa ruta del cliente; no se presupone una causa interna del motor no verificada.

Se mantiene intacta `20261024000000_server_default_role`, ya aplicada. Una nueva
migración `20261025000000_default_role_prisma_compatibility` solo agrega el DEFAULT
de Server.id: no reescribe IDs, no elimina/recrea la FK ni modifica asignaciones.
Esto evita cambiar checksums del historial y permite actualizar bases existentes.
Se prefirió esta solución nativa a columnas redundantes, triggers o generar UUIDs
manualmente en cada consumidor. Desplegar la migración antes del cliente nuevo.

Se verificaron actualización e instalación desde cero en dos bases temporales,
`migrate dev` sin diferencias y diff vacío. Las pruebas de regresión verifican
UUIDs automáticos, explícitos y bulk/nested, preservación de la FK y datos
históricos, y que Migrate no vuelva a proponer cambios.

Solo serializable sin lock permitiría serializar un join antes de una actualización
que confirma primero: es consistente, pero podría asignar un valor que ya cambió
al confirmar el join. El lock explícito evita esa ambigüedad. No es global; joins
comparten el lock y configurar puede esperar por ellos. No mantenerlo durante
futuro I/O remoto de los checkers.

No se agregan eventos: membership.added conserva su contrato. DELETE de roles
valida el predeterminado dentro de su transacción serializable y devuelve
409 DEFAULT_ROLE_CANNOT_BE_DELETED. La FK sigue protegiendo carreras y SQL directo.
La eliminación no cambia esta relación ni requiere otra migración; tras quitar
o reemplazar el predeterminado, el anterior puede eliminarse. Sin retroactividad,
migración de asignaciones, invalidación de sesiones ni implementación Web/Mobile.
