# Pruebas

Ejecutar desde la carpeta discordia-servers con Node 24 activo.

`npm test` verifica contratos HTTP y reglas de dominio con dependencias simuladas.

Para probar HTTP y persistencia con PostgreSQL real, con `.env` configurado y
las migraciones aplicadas:

```bash
npm run test:integration
```

Las pruebas inician la aplicación en puertos libres, crean datos temporales y
los eliminan al terminar. Cubren servidores, canales, invitaciones y la outbox
transaccional contra PostgreSQL.
