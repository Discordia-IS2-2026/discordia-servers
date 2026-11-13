# Evolución de miembros

`GET /servers/{serverId}/member-growth?period=7d|30d|90d`

Solo el propietario o un miembro con rol `ADMINISTRATOR` puede consultar. Sin
identidad: 401; sin permisos: 403. El período es obligatorio y la respuesta no
se almacena en caché compartida.

```json
{
  "serverId": "00000000-0000-4000-8000-000000000001",
  "period": "7d",
  "from": "2026-10-27T00:00:00.000Z",
  "to": "2026-11-02T12:00:00.000Z",
  "points": [
    { "date": "2026-10-27", "members": 3 },
    { "date": "2026-10-28", "members": 2 },
    { "date": "2026-10-29", "members": 2 },
    { "date": "2026-10-30", "members": 3 },
    { "date": "2026-10-31", "members": 3 },
    { "date": "2026-11-01", "members": 2 },
    { "date": "2026-11-02", "members": 4 }
  ]
}
```

`points` tiene exactamente 7, 30 o 90 fechas consecutivas en UTC, de la más
antigua a la actual. Cada punto es la cantidad de miembros al terminar ese día
UTC; para el día en curso se usa el instante `to`. El miembro cuenta desde el
alta hasta el instante de baja; una baja por salida o ban reduce los siguientes
puntos. Si sale y vuelve a entrar, se cuentan los intervalos correspondientes.
Un servidor vacío produce puntos con cero, no una lista vacía.

La migración agrega `leftAt` al historial de altas y registra automáticamente
las futuras bajas en la misma transacción que elimina la membresía. Las bajas
anteriores a la migración no tienen fecha recuperable: sus altas se cierran en
el momento de ingreso para evitar mostrarlas como miembros todavía activos.
Por eso los puntos históricos anteriores a la migración pueden subestimar el
total; los datos posteriores sí registran altas y bajas.
