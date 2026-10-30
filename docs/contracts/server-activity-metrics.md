# Metricas de actividad del servidor

Estado: base del contrato. El endpoint y la interfaz todavia no estan habilitados;
se implementaran en CA1, CA2 y CA3.

## Consulta prevista

`GET /servers/{serverId}/activity-metrics?period=7d|30d|90d`

- `period` es obligatorio. Los periodos son ventanas moviles de 7, 30 o 90 dias de
  24 horas. Se calcula un unico `to` al iniciar la consulta y se usa el intervalo
  semiabierto `[from, to)` en UTC.
- `serverId` debe ser UUID. La respuesta no debe almacenarse en cache compartida.
- Solo el owner o un miembro con rol `ADMINISTRATOR` puede consultar. La
  autorizacion debe resolverse en el servicio de servidores, no solo en la UI.

Respuesta prevista (`200`):

```json
{
  "serverId": "00000000-0000-0000-0000-000000000001",
  "period": "7d",
  "from": "2026-10-23T12:34:56.000Z",
  "to": "2026-10-30T12:34:56.000Z",
  "activeMembers": 12,
  "messagesSent": 48,
  "newMembers": 3,
  "hasActivity": true
}
```

## Definiciones

- `activeMembers`: usuarios distintos que enviaron al menos un mensaje en un
  canal del servidor durante el intervalo. Los mensajes directos no cuentan.
- `messagesSent`: mensajes creados en canales del servidor durante el intervalo;
  editar o borrar despues no cambia este contador.
- `newMembers`: incorporaciones al servidor durante el intervalo, incluso si
  luego el usuario salio. Requiere conservar el historial de altas, no basta
  contar las membresias actuales.
- `hasActivity`: `true` si cualquiera de los tres contadores es mayor que cero.
  Con los tres en cero, los clientes mostraran el estado sin actividad de CA2.

La implementacion de CA1 debera conservar eventos historicos o agregados con
deduplicacion de mensajes y altas. No debe inferir actividad historica a partir
de las membresias o mensajes actualmente existentes si eso pierde bajas o
eliminaciones.
