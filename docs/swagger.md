# Swagger UI

Con las dependencias instaladas, iniciar la API:

```bash
nvm use
npm install
npm run dev
```

- Interfaz interactiva: http://localhost:4020/docs
- Documento OpenAPI: http://localhost:4020/openapi.json

Se documentan los endpoints implementados: `GET /livez`, `GET /readyz`,
`POST /servers`, `POST /servers/{serverId}/channels`, creación de invitaciones
y revocación de invitaciones.

Las respuestas de error de la API usan Problem Details con Content-Type
`application/problem+json`. Swagger muestra el schema común en cada status de
error. Readiness conserva su representación especial `{ "status": "not ready" }`.

## Crear un servidor desde Swagger

1. Pulsar **Authorize**, ingresar un UUID para `X-User-Id` y confirmar.
2. Abrir **POST /servers** y pulsar **Try it out**.
3. Completar el nombre y pulsar **Execute**.

La operación crea el servidor, la membresía del owner y sus dos canales
iniciales dentro de una única transacción.

## Crear un canal desde Swagger

1. Tener un servidor existente en PostgreSQL —puede crearse desde el endpoint
   anterior— y copiar su `id` y `ownerId`.
2. Pulsar **Authorize**, ingresar el UUID de `ownerId` y confirmar.
3. Abrir **POST /servers/{serverId}/channels** y pulsar **Try it out**.
4. Completar `serverId` y el JSON. El ejemplo de texto no necesita categoría
   ni posición. Para usar categoría, ingresar el ID real de una del mismo servidor.
5. Pulsar **Execute** y revisar la respuesta. Esta operación crea un canal real.

Los endpoints de salud no requieren identidad. PostgreSQL debe estar disponible
para readiness y creación; visualizar la documentación no consulta la base.

El contrato OpenAPI se mantiene en `src/docs/openapi.ts`. La descripción
detallada del comportamiento, errores y reglas de creación de canales se
encuentra en [channels-api.md](contracts/channels-api.md).
