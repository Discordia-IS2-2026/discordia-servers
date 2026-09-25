# Pruebas

Ejecutar desde la carpeta discordia-servers con Node 24 activo.

Las suites están separadas por responsabilidad:

- `npm test`: unitarios aislados y contratos HTTP rápidos con dependencias simuladas.
- `npm run test:coverage`: la misma capa con umbrales mínimos de 70% para líneas,
  branches y funciones. Solo se excluye el cliente generado de Prisma.
- `npm run test:integration`: repositorios, constraints, concurrencia y transacciones
  contra PostgreSQL real.
- `npm run test:messaging`: eliminación individual y de servidor, outbox y dos
  publicadores concurrentes contra PostgreSQL y RabbitMQ reales. Usa un schema
  y exchange temporales propios; verifica publisher confirms, eventos sin ruta,
  formato compatible con Messaging y recepción de un evento por canal.
- `npm run test:e2e`: wiring crítico contra `node dist/index.js` y PostgreSQL real;
  requiere ejecutar `npm run build` previamente.

Para probar HTTP y persistencia con PostgreSQL real, con `.env` configurado y
las migraciones aplicadas:

```bash
npm run test:integration
```

Las pruebas inician la aplicación en puertos libres, crean datos temporales y
los eliminan al terminar. Cubren servidores, canales, invitaciones y la outbox
transaccional contra PostgreSQL.

En CI, integration y E2E reciben instancias independientes y limpias de
PostgreSQL 17. Antes de cada suite se ejecuta `prisma migrate deploy`, por lo que
también se verifica que la cadena completa de migraciones sea aplicable desde
una base vacía.
