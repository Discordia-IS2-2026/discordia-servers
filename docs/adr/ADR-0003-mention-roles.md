# ADR 0003 — Mención a roles (CA2): permiso, defaults del servidor y expansión

- Estado: Aceptado
- Fecha: 2026-10-19
- Repos afectados: `discordia-servers`, `discordia-messaging`, `discordia-web`, `discordia-mobile`
- Relacionado con: US de menciones (CA1 usuarios), ADR-0002 de mensajería

## Contexto

CA1 resolvió la mención a usuarios (`<@userId>`) contra los miembros reales del
servidor. CA2 agrega `<@&roleId>`: un miembro menciona un rol y **todos los
miembros con ese rol** reciben la notificación destacada.

El catálogo de permisos (`Role.permissions`, agregado por el épico de roles) es
**aditivo**: la unión de los roles asignados. El owner y quien tenga
`ADMINISTRATOR` reciben todo el catálogo. No existe un rol `@everyone` ni un rol
por defecto del servidor (`DEFAULT_ROLE_PERMISSIONS` está vacío a propósito).

El requisito de producto es que **todos los miembros puedan mencionar roles por
defecto**, pero que un moderador pueda **quitarles** esa posibilidad.

## Decisión

1. **Permiso nuevo `MENTION_ROLES`** en `VALID_PERMISSIONS`. Se agregó también a
   los CHECK de PostgreSQL (`Role_permissions_valid`,
   `ChannelRolePermission_{allow,deny}_valid`) con una migración nueva.

2. **`Server.defaultPermissions`** (TEXT[], default
   `['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE', 'MENTION_ROLES']`) como
   línea base de permisos de **todo miembro**, exista o no un rol: el equivalente
   funcional al `@everyone` de Discord sin introducir todavía un rol por defecto.
   Los permisos base de un miembro son `defaultPermissions ∪ roles`. Owner y
   `ADMINISTRATOR` siguen recibiendo el catálogo completo. Las capacidades
   básicas (`VIEW_CHANNEL`, `SEND_MESSAGES`, `CONNECT_VOICE`) son necesarias
   porque `check-membership` exige `VIEW_CHANNEL`: sin ellas, un miembro sin
   roles quedaba sin acceso a los canales.

3. **Revocación por el moderador**: `PUT /servers/{serverId}/permissions`
   (owner o `ADMINISTRATOR`) reemplaza `defaultPermissions`. Quitar
   `MENTION_ROLES` se lo quita a todos los miembros que no lo tengan además por
   un rol; dárselo a un rol lo vuelve a habilitar para ese subconjunto. No se
   agregó un `deny` por miembro: el modelo sigue siendo aditivo y la revocación
   es a nivel de servidor/rol.

4. **Expansión en `discordia-servers`, no en los clientes.** El endpoint interno
   `GET /internal/servers/{serverId}/mentions` acepta `userIds`, `roleIds` y el
   header opcional `x-user-id` (autor). Devuelve `{ userIds, roleIds }`:
   `roleIds` son los roles aceptados (existen en el servidor y el actor puede
   mencionarlos) y `userIds` incluye a sus miembros. Messaging persiste esa lista
   expandida como `mentions`, así el resaltado y el fan-out siguen siendo
   idénticos a CA1. `mentionedRoles` viaja aparte para renderizar el chip.

5. **Fail-soft, nunca 403 en el envío.** Sin identidad, sin `MENTION_ROLES`, con
   un rol ajeno o con un actor que no es miembro, los roles no se aceptan ni se
   expanden. El mensaje se envía igual y el token queda como texto plano (mismo
   criterio que CA1 con ids no validados y CA4 del enunciado).

6. **`GET /servers/{serverId}/roles`** (solo miembros) para el autocompletado y
   la resolución de nombres de rol en web/mobile.

## Consecuencias

- La migración agrega una columna con `DEFAULT`, recrea tres CHECK y hace
  backfill de los permisos básicos en servidores existentes; no borra permisos
  que un moderador ya haya quitado.
- Todo servidor queda con `VIEW_CHANNEL`, `SEND_MESSAGES`, `CONNECT_VOICE` y
  `MENTION_ROLES` por defecto (todos pueden ver canales y mencionar roles hasta
  que un moderador lo cambie).
- La expansión de un rol grande produce `mentions` proporcional a sus miembros,
  acotada por `MAX_RESOLVED_MENTION_USERS` (1000) y con el fan-out actual de
  Notifications (una fila y un `mention.received` por usuario). Si un servidor
  supera ese tope, el recordatorio queda truncado; la alternativa (fan-out
  asíncrono por rol) es trabajo futuro.
- `@everyone` quedó reservado en CA2; CA3 lo implementa con el permiso opt-in
  `MENTION_EVERYONE` y el parámetro `everyone` del endpoint (ver
  [ADR-0004](ADR-0004-mention-everyone.md)).
- No hay todavía UI de administración de roles/permisos en web ni mobile; la
  revocación se hace por API y el cliente ofrece los roles en el autocompletado
  (si el backend no los valida, se ven como texto).
