# Manejo de errores HTTP

La API utiliza Problem Details para las respuestas de error de sus endpoints:

```http
Content-Type: application/problem+json
```

```json
{
  "type": "about:blank",
  "title": "Bad Request",
  "status": 400,
  "detail": "invalid JSON body",
  "instance": "/servers"
}
```

`instance` contiene únicamente el pathname y nunca incluye el query string.

Los errores controlados pueden agregar `code`, opcional y estable. En batch de
overrides, `CHANNEL_PERMISSIONS_VERSION_CONFLICT` identifica un 409 por versión
vieja; no debe confundirse con el 409 de FK ni reintentarse ciegamente. El resto
de errores conserva los cinco campos existentes cuando no tiene código.

`HttpError` es la base de los errores controlados. Sus especializaciones
representan los estados HTTP usados por validación, autenticación temporal,
autorización, recursos inexistentes, métodos no permitidos y conflictos. El
handler HTTP global los convierte a Problem Details y conserva headers
específicos como `Allow`.

El mismo handler traduce un error de foreign key `P2003` de Prisma a `409
Conflict`. El retry de `P2002` al generar códigos de invitación sigue siendo
responsabilidad de ese caso de uso.

Las excepciones inesperadas se registran internamente y producen un `500
Internal Server Error` con el detalle genérico `internal server error`. El
cliente nunca recibe el mensaje interno, stack trace, consulta de base de datos
ni otros detalles sensibles.

El logging HTTP registra `method`, `path`, `statusCode` y `durationMs`, sin body,
headers ni query string. Los segmentos bearer de rutas de invitación se
reemplazan por `[REDACTED]`. `/livez` se registra en nivel `debug` para reducir
ruido. La redaction de Pino continúa protegiendo passwords, tokens,
authorization y email.

## Excepción para readiness

`/readyz` es un health probe. La indisponibilidad de PostgreSQL no representa
un error normal de la API: conserva la respuesta `503` con
`application/json` y `{ "status": "not ready" }`. La causa se registra en los
logs internos. Liveness y las respuestas exitosas tampoco cambian de contrato.
