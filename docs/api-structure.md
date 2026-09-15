# Esqueleto de la API

La API utiliza HTTP nativo de Node.js, TypeScript y Prisma.

```text
src/
  index.ts                # Arranque, escucha y cierre del servidor
  app.ts                  # Creación del servidor HTTP, sin abrir el puerto
  config/                 # Configuración de entorno
  infra/database/         # Cliente Prisma compartido
  logging/                # Logger
  modules/
    channels/index.ts     # Tipo Channel y enum ChannelType de Prisma
    categories/index.ts   # Tipo Category de Prisma
    servers/              # Routes, service, repository y DTOs de servidores
prisma/schema.prisma      # Modelos y relaciones
```

Los módulos reutilizan los tipos generados por Prisma para evitar duplicar
los modelos. El módulo de canales incluye validación y creación transaccional
en `create-channel.ts`. `app.ts` conecta el endpoint con los helpers de JSON,
errores e identidad temporal de `src/http/`.

Además de `GET /livez` y `GET /readyz`, están implementados `POST /servers` y
`POST /servers/:serverId/channels`. Sus contratos están documentados en
[servers-api.md](contracts/servers-api.md) y [channels-api.md](contracts/channels-api.md).

Cuando se implementen los casos de uso, cada módulo podrá incorporar sus
controladores, servicios y acceso a datos. La validación deberá comprobar
que la categoría de un canal pertenezca al mismo servidor.

## Preparación

Con Node 24 activo y las variables de `.env.example` configuradas:

```bash
nvm use
npm install
npx prisma generate --config prisma7.config.ts
npm run typecheck
npm run build
npm run dev
```

El esquema incluye Channel y Category y su migración está versionada.
Antes de usar el endpoint, aplicar las migraciones con
`npx prisma migrate deploy --config prisma7.config.ts`.
