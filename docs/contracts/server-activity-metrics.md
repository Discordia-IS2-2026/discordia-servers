# Metricas de actividad del servidor

Estado: CA1, CA2 y CA3 implementados. El endpoint devuelve los tres contadores y
`hasActivity`; Web y Mobile muestran un mensaje explicito cuando no hubo
actividad en el periodo seleccionado, en lugar de mostrar contadores vacios.

## Consulta prevista

`GET /servers/{serverId}/activity-metrics?period=7d|30d|90d`

- `period` es obligatorio. Los periodos son ventanas moviles de 7, 30 o 90 dias de
  24 horas. Se calcula un unico `to` al iniciar la consulta y se usa el intervalo
  semiabierto `[from, to)` en UTC.
- `serverId` debe ser UUID. La respuesta no debe almacenarse en cache compartida.
- Solo el owner o un miembro con rol `ADMINISTRATOR` puede consultar. La
  autorizacion se resuelve en el servicio de servidores, no solo en la UI.
  Un miembro sin ese rol (incluso con `MANAGE_ROLES`) y un no miembro reciben
  `403`; una solicitud sin identidad recibe `401`. No se consulta actividad
  antes de autorizar. Web y Mobile ocultan el panel cuando `canManage` es falso.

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
  Con los tres en cero, los clientes muestran "No hubo actividad en este período."
  El mensaje se oculta al seleccionar otro periodo con actividad y no reemplaza
  los estados de carga o error.

Las altas posteriores a la migración se conservan en `MembershipJoin` aunque
el usuario salga o sea vetado. Se recuperan las membresías todavía existentes
al migrar; las altas de quienes ya habían salido no se pueden reconstruir.
Los mensajes nuevos se registran además en un historial por servidor que
permanece al borrar mensajes o canales; la consulta combina ese historial con
las particiones de canales existentes y elimina duplicados. No se pueden
reconstruir mensajes de canales purgados antes de desplegar este historial. El
historial de altas previo a la migración también puede estar incompleto.

La consulta de mensajes usa `POST /internal/activity-messages` en messaging,
protegido con `ACTIVITY_SERVICE_TOKEN` y no expuesto por el gateway. Ambos
servicios deben tener el mismo token y servers necesita `MESSAGING_SERVICE_URL`.
