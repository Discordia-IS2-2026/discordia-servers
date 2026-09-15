# Crear un canal

`POST /servers/{serverId}/channels`

Requiere `Content-Type: application/json` y `X-User-Id` con el UUID del dueño
del servidor. La identidad por header es el mock temporal del proyecto, no
autenticación verificada. Por ahora solo el owner puede crear canales.

```json
{
  "name": "general",
  "type": "TEXT",
  "position": 0,
  "categoryId": null
}
```

- `serverId`: UUID del servidor existente, en la URL.
- `name`: obligatorio; entre 1 y 100 caracteres tras quitar espacios externos.
- `type`: obligatorio; `TEXT` o `VOICE`.
- `position`: opcional; entero no negativo, con posiciones desde 0. Si se omite,
  se agrega al final. Si se indica, desplaza una posición a los canales desde ese lugar. El orden es por servidor y categoría (null forma un grupo propio). No se aceptan posiciones posteriores al final del grupo. La inserción y los desplazamientos son atómicos; las creaciones concurrentes se serializan mediante un bloqueo del servidor.
- `categoryId`: opcional o null; si se envía, debe ser un UUID de una categoría
  existente del mismo servidor.
- No se aceptan otros campos. El límite del cuerpo es de 16 KiB.

Responde **201** con el canal creado: `id`, `serverId`, `name`, `type`,
`position`, `categoryId` y `createdAt` (fecha ISO 8601).

Los errores tienen formato `{ "error": "mensaje" }`:

| Estado | Motivo                                                                  |
| ------ | ----------------------------------------------------------------------- |
| 400    | JSON, campos o UUID inválidos; categoría inexistente o de otro servidor |
| 401    | Falta `X-User-Id` o no es un UUID                                       |
| 403    | El usuario no es el dueño                                               |
| 404    | No existe el servidor                                                   |
| 405    | Método distinto de POST para esta ruta                                  |
| 409    | Una referencia desapareció durante la creación                          |
| 413    | Cuerpo demasiado grande                                                 |
| 415    | Content-Type distinto de application/json                               |
| 500    | Error interno                                                           |

## Preparación y ejemplo desde WSL

Con `.env` configurado y PostgreSQL disponible:

```bash
nvm use
npx prisma generate --config prisma7.config.ts
npx prisma migrate deploy --config prisma7.config.ts
npm run dev
```

En otra terminal, reemplazar los UUID por los de un servidor y su owner
existentes (todavía no hay endpoint para crear servidores):

```bash
curl -i -X POST http://localhost:4020/servers/11111111-1111-4111-8111-111111111111/channels \
  -H 'Content-Type: application/json' \
  -H 'X-User-Id: 22222222-2222-4222-8222-222222222222' \
  -d '{"name":"general","type":"TEXT"}'
```
