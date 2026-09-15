# Swagger UI

Con las dependencias instaladas, iniciar la API:

```bash
nvm use
npm install
npm run dev
```

- Interfaz interactiva: http://localhost:4020/docs
- Documento OpenAPI: http://localhost:4020/openapi.json

Se documentan los endpoints implementados: `GET /livez`, `GET /readyz` y
`POST /servers/{serverId}/channels`.

## Crear un canal desde Swagger

1. Tener un servidor existente en PostgreSQL y copiar su `id` y `ownerId`.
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
