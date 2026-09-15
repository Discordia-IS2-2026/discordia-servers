# Pruebas de canales

Ejecutar desde la carpeta discordia-servers con Node 24 activo.

`npm test` verifica el contrato HTTP con un cliente de base de datos simulado.

Para probar HTTP y persistencia con PostgreSQL real, con `.env` configurado y
las migraciones aplicadas:

```bash
npm run test:integration
```

La prueba inicia la aplicación en un puerto libre, crea servidores y categorías
temporales con UUID aleatorios y elimina sus datos al terminar. Comprueba
creación, orden, inserciones concurrentes y rechazos sin cambios en la base.
