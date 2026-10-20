# ADR 0004 — Mención a todo el servidor (CA3): permiso opt-in y expansión

- Estado: Aceptado
- Fecha: 2026-10-19
- Repos afectados: `discordia-servers`, `discordia-messaging`, `discordia-notifications`, `discordia-web`, `discordia-mobile`
- Relacionado con: CA1 (menciones a usuarios), CA2 (menciones a roles), ADR-0003

## Contexto

CA1 resolvió `<@userId>` y CA2 `<@&roleId>`. CA3 agrega el token literal
`@everyone`: un miembro con el permiso correspondiente menciona a **todo el
servidor** y todos los miembros del canal reciben la notificación destacada.

El modelo de permisos ya distingue permisos por rol y `Server.defaultPermissions`
(la línea base de todo miembro, equivalente al `@everyone` de Discord). A
diferencia de `MENTION_ROLES`, mencionar a todo el servidor es una capacidad
sensible: no debe quedar habilitada para cualquiera sin una decisión explícita.

## Decisión

1. **Permiso nuevo `MENTION_EVERYONE`** en `VALID_PERMISSIONS` y en los CHECK de
   PostgreSQL (`Role_permissions_valid`,
   `ChannelRolePermission_{allow,deny}_valid`). **No** se agrega a
   `DEFAULT_MEMBER_PERMISSIONS`.

2. **Opt-in y revocable.** El owner o un `ADMINISTRATOR` puede concederlo a todos
   agregándolo a `Server.defaultPermissions` (`PUT /servers/{serverId}/permissions`)
   o concederlo a un subconjunto asignándolo a un rol. Owner y `ADMINISTRATOR`
   siempre pueden, porque reciben el catálogo completo. La UI de ajustes del
   servidor expone un toggle para el default, igual que el de CA2.

3. **Detección del token en Messaging.** `@everyone` se detecta como palabra
   completa, sin distinguir mayúsculas, precedido por inicio o un carácter no
   alfanumérico (para no matchear `foo@everyone`). La detección no reemplaza la
   validación: Messaging consulta a Servers con `everyone=true`.

4. **Expansión en `discordia-servers`, no en los clientes.** El endpoint interno
   `GET /internal/servers/{serverId}/mentions` acepta `everyone=true` (junto con
   `userIds`/`roleIds`) y el header `x-user-id`. Devuelve
   `{ userIds, roleIds, everyone }`; si el actor tiene `MENTION_EVERYONE`,
   expande todos los miembros del servidor en `userIds` y devuelve
   `everyone: true`. El fan-out y el resaltado siguen siendo los mismos que CA1.

5. **Persistencia explícita del flag.** `Message.mentionsEveryone` (Cassandra
   `mentions_everyone`) viaja en el mensaje y en `message.created`. Permite a los
   clientes renderizar el chip `@everyone` sin adivinar a partir de `mentions`
   (que además puede estar truncado). Notifications lo ignora: ya recibe la lista
   expandida.

6. **Fail-soft, nunca 403 en el envío.** Sin identidad, sin `MENTION_EVERYONE`,
   con un autor que no es miembro o si Servers falla, el token queda como texto
   plano y el mensaje se envía igual. La respuesta `everyone: false` indica que
   no se aceptó.

7. **Autocompletado condicionado por permisos efectivos.** `GET
/servers/{serverId}/permissions` agrega `actorPermissions` (defaults ∪ roles,
   todo el catálogo para owner/`ADMINISTRATOR`). Web y mobile ofrecen `@everyone`
   en el autocompletado solo si ese conjunto incluye `MENTION_EVERYONE`; no
   adivinan por `canManage` ni por el nombre del usuario. Si el permiso se
   revoca, el backend igualmente lo rechaza al enviar.

## Consecuencias

- Todo servidor existente y nuevo queda con `@everyone` **deshabilitado** para
  miembros comunes hasta que el owner/administrador lo habilite. Esto difiere del
  default de CA2 y es intencional.
- La expansión de `@everyone` produce `mentions` proporcional a los miembros del
  servidor, acotada por `MAX_RESOLVED_MENTION_USERS` (1000). Si el servidor supera
  ese tope, el recordatorio queda truncado; el fan-out asíncrono por servidor
  queda como trabajo futuro.
- Se agrega la columna `mentions_everyone` a `messages_by_channel`: las keyspaces
  existentes necesitan `ALTER TABLE ... ADD mentions_everyone boolean;` antes de
  desplegar (ver README de Messaging).
- El cliente web/mobile muestra `@everyone` como chip solo si el mensaje trae
  `mentionsEveryone: true`; un intento sin permiso se ve como texto.
