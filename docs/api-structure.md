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
prisma/schema.prisma      # Modelos y relaciones
```

Los módulos reutilizan los tipos generados por Prisma para evitar duplicar
los modelos. Todavía no hay controladores, servicios, consultas ni endpoints
de canales o categorías. Los únicos endpoints existentes son los de salud
`GET /livez` y `GET /readyz`; las demás solicitudes reciben un 404.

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

El esquema incluye Channel y Category, pero este esqueleto no crea ni aplica
migraciones a la base de datos. Antes de implementar su persistencia será
necesario crear y revisar la migración correspondiente.
