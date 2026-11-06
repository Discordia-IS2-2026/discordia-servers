# Métricas globales de la plataforma

`GET /staff/metrics?period=7d|30d|90d` devuelve:

```json
{
  "period": "7d",
  "from": "2026-10-26T12:00:00.000Z",
  "to": "2026-11-02T12:00:00.000Z",
  "activeUsers": 3,
  "serversCreated": 2,
  "messagesSent": 12
}
```

El período es obligatorio: ventana móvil UTC de 7, 30 o 90 días de 24 horas,
con límite inferior incluido y superior excluido. `activeUsers` cuenta autores
distintos de mensajes en servidores, incluso si publicaron en varios servidores;
los mensajes directos no se incluyen. `serversCreated` cuenta servidores creados
en el período. `messagesSent` cuenta mensajes creados en los canales de todos los
servidores; ediciones y borrados posteriores no alteran el total. Un registro
de creación independiente del servidor conserva el recuento tras su borrado y
permite consultar la actividad archivada. Al aplicar la migración se recuperan
los servidores existentes, pero no pueden reconstruirse los que se eliminaron
antes de instalar este registro. El historial
de actividad conserva mensajes de canales eliminados desde su despliegue; no
puede reconstruir mensajes purgados antes de esa fecha.

Sin actividad, los tres valores son cero. La respuesta usa
`Cache-Control: private, no-store`. El Gateway y el servicio de servidores
verifican el rol `staff` con el access token. Sin token: 401; sin rol staff: 403. Un período inválido o ausente: 400. Si messaging no está disponible, la
API responde 503 en lugar de presentar totales parciales como si fueran
correctos.

El servicio de servidores requiere `MESSAGING_SERVICE_URL` y el mismo
`ACTIVITY_SERVICE_TOKEN` configurado en messaging.
