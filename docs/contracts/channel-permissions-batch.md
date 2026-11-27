# Guardado batch y versión de overrides

## Lectura

`GET /servers/{serverId}/channels/{channelId}/permissions` conserva sus campos y
agrega `version` (entero PostgreSQL no negativo). Canales históricos y nuevos
comienzan en `0`. El GET y el batch devuelven `Cache-Control: private, no-store`.

```json
{
  "channelId": "11111111-1111-4111-8111-111111111111",
  "channelType": "TEXT",
  "version": 5,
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
      "channelId": "11111111-1111-4111-8111-111111111111",
      "roleId": "22222222-2222-4222-8222-222222222222",
      "name": "Moderadores",
      "position": 1,
      "configured": true,
      "allow": [],
      "deny": ["SEND_MESSAGES"]
    },
    {
      "channelId": "11111111-1111-4111-8111-111111111111",
      "roleId": "33333333-3333-4333-8333-333333333333",
      "name": "Miembros",
      "position": 0,
      "configured": false,
      "allow": [],
      "deny": []
    }
  ]
}
```

## Escritura atómica

```http
PUT /servers/{serverId}/channels/{channelId}/permissions/batch
Content-Type: application/json
```

```json
{
  "expectedVersion": 5,
  "changes": [
    { "roleId": "22222222-2222-4222-8222-222222222222", "allow": ["VIEW_CHANNEL"], "deny": [] },
    { "roleId": "33333333-3333-4333-8333-333333333333", "reset": true }
  ]
}
```

Respuesta `200`: snapshot completo con **exactamente la estructura del GET**,
incluidos todos los roles en `position DESC, id ASC` y la versión confirmada
(`6` para el ejemplo si cambió la configuración). No hay wrapper adicional.
La lectura del snapshot y las escrituras ocurren en la misma transacción.

- Entre 1 y 50 cambios, además del límite HTTP global de **16 KiB**.
- `expectedVersion`: entero entre 0 y 2147483647, obligatorio incluso para no-op.
- Role IDs UUID sin duplicados, existentes y pertenecientes al servidor.
- Cada cambio es un reemplazo completo de ambos arrays o `reset: true`.
- No se mezclan reset y arrays; no se permiten campos desconocidos.
- Se aplican catálogo, normalización de duplicados, disjunción y ámbitos actuales:
  TEXT admite VIEW_CHANNEL, SEND_MESSAGES, MENTION_ROLES, MENTION_EVERYONE, PIN_MESSAGES,
  MANAGE_MESSAGES;
  VOICE admite VIEW_CHANNEL, CONNECT_VOICE, SEND_MESSAGES, MENTION_ROLES,
  MENTION_EVERYONE (chat de texto del canal de voz). Sin conversión de requests.
- Owner o Membership real con ADMINISTRATOR por roles asignados. MANAGE_ROLES,
  defaults y overrides no conceden esta autoridad. Sin límites jerárquicos nuevos.

## Qué cambia la versión

Un batch incrementa **una vez** si alguno de sus cambios modifica filas/arrays.
PUT individual y DELETE individual usan el mismo contador, sin exigir versión
al cliente y conservando sus respuestas anteriores (`200` con cuatro campos y
`204` sin body, respectivamente).

La igualdad de arrays se evalúa como conjuntos; orden/duplicados no cambian el
significado. Repetir un PUT idéntico, resetear una fila ausente o un batch entero
redundante no incrementa la versión. Primero se comprueba expectedVersion: un
batch redundante con versión vieja igualmente recibe 409.

Crear una fila vacía es un cambio persistido (`configured=true`). Eliminarla es
otro (`configured=false`), aunque ambos resultados efectivos sean INHERIT.
`reset: true` elimina solo esa pareja canal/rol; nunca modifica roles o membresías.

## Errores y concurrencia

`400` por input inválido; `401` sin identidad; `403` sin autoridad; `404` por
servidor/canal/rol inexistente o ajeno; `405` con `Allow: PUT`; `413`/`415` del
lector JSON. Errores inesperados usan `500` genérico. El conflicto optimista:

```json
{
  "type": "about:blank",
  "title": "Conflict",
  "status": 409,
  "detail": "channel permissions changed; reload the configuration before saving",
  "instance": "/servers/11111111-1111-4111-8111-111111111111/channels/44444444-4444-4444-8444-444444444444/permissions/batch",
  "code": "CHANNEL_PERMISSIONS_VERSION_CONFLICT"
}
```

Se usa compare-and-swap de Channel.permissionsVersion dentro de la transacción
serializable existente. Todos los writes posteriores y el contador revierten
juntos ante cualquier error. Los retries releen autorización, versión y recursos;
no incrementan por cada intento fallido. Dos batches que efectivamente escriben
contra la misma versión no pueden confirmar ambos. Los no-op pueden confirmar
sin consumir una versión. Un fallo de FK concurrente conserva el 409 genérico
existente, sin confundirse con el código de versión.

Una respuesta exitosa perdida puede hacer que repetir el request reciba 409:
**no hay idempotencia de petición ni claves de deduplicación**. Recargar y
reconciliar, no reintentar ciegamente. Versión agotada: 409 con
`CHANNEL_PERMISSIONS_VERSION_EXHAUSTED`; no se reinicia ni desborda el contador.

La versión cubre escrituras de overrides por estos endpoints; no es una revisión
de Role.permissions, jerarquía, defaults ni asignaciones. DELETE de roles participa:
incrementa una vez por canal que tenía overrides del rol, incluidos los vacíos,
dentro de la misma transacción que los cascades y la compactación. Batches con
versión anterior reciben CHANNEL_PERMISSIONS_VERSION_CONFLICT; DELETE duplicado
devuelve 404 sin consumir otra versión. Canales sin override no cambian de versión;
si un batch menciona un rol ya eliminado, devuelve 404. SQL directo y futuros
escritores requieren coordinación adicional para participar del protocolo.
No se agregan triggers, eventos, invalidación de
sesiones ni cambios en resolución efectiva de permisos.
