# Contexto de usuario para el expediente de staff

`GET /staff/users/{userId}/dossier` verifica el JWT, rol staff y revocación antes
de consultar datos. El gateway aplica la misma restricción. Cache-Control:
`private, no-store`. El contrato completo está en OpenAPI, operación
`getStaffUserDossier`.

Devuelve membresías actuales con servidor, reportes cuyo targetUserId coincide
(usuario o autor del mensaje, todos los estados), los últimos 20 ingresos y el
historial de medidas. Los servidores suspendidos siguen siendo investigables.
Listas ordenadas por fecha e id descendentes. No requiere que staff sea miembro.
Este servicio no conoce si la cuenta existe: un UUID sin contexto da listas
vacías. El backoffice valida la cuenta contra el expediente de discordia-users.

`UserModerationAction` conserva baneos, levantamientos de baneo, expulsiones,
aislamientos y levantamientos manuales de aislamientos vigentes. Incluye usuario,
servidor, responsable, motivo si existe, fecha y vencimiento si aplica. Se escribe
en la misma transacción que la medida y no se elimina al levantarla o borrar el
servidor. Las salidas voluntarias no se registran como expulsiones. Repetir un baneo
o levantar un aislamiento inexistente/vencido no duplica medidas.

Aplicar `npm run prisma:deploy` y generar el cliente (`npm run prisma:generate`)
antes de desplegar. La migración recupera los baneos y aislamientos guardados;
las medidas anteriores ya borradas no se pueden reconstruir. Los reportes e
ingresos conservan su ciclo de vida actual y desaparecen al eliminar su servidor.
