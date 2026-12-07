# Expediente de servidor

`GET /staff/servers/{serverId}/dossier` devuelve `server` (el contrato del listado,
incluidos creación, miembros actuales y estado), `reports`, `suspensions` y
`moderationActions`. Solo admite JWT de staff verificado y no revocado. No exige
que el staff pertenezca al servidor y permite consultar servidores suspendidos.
UUID inválido: 400; sesión inválida: 401; rol común: 403; servidor inexistente: 404.
Responde `Cache-Control: private, no-store`. El contrato completo está en OpenAPI.

Los reportes son los de usuarios y mensajes dentro de ese servidor, en todos sus
estados, ordenados por fecha e id descendentes. Incluyen la evidencia de mensaje
ya guardada al reportarlo. `suspensions` conserva suspensiones y reactivaciones
de plataforma. `moderationActions` conserva medidas aplicadas sobre miembros
(baneos, levantamientos, expulsiones y aislamientos), incluso si ya no pertenecen
al servidor. El backoffice distingue el destinatario de cada medida y resuelve
los nombres mediante `GET /admin/users/names` de users.

`GET /staff/servers/{serverId}/activity-metrics?period=7d` exige los mismos permisos.
También admite `30d` y `90d`; el expediente muestra los últimos 7 días. Reutiliza
las métricas de messaging, con su token interno y validación de respuesta, para
contar mensajes y participantes por día UTC. Incluye canales de texto, hilos y
el archivo de actividad conservado, sin exponer textos de mensajes no reportados.
Una indisponibilidad de messaging devuelve 503; no se reemplaza por cero.

El backoffice consulta ambas fuentes por separado: conserva los datos de servidor,
reportes y medidas cuando no puede obtener la actividad, con aviso y reintento.
Actualizar es manual, sin polling. No se listan servidores eliminados; sus
expedientes devuelven 404, igual que el listado de servidores vivos.

Aplicar `npm run prisma:deploy` antes de desplegar para crear el índice de medidas
por servidor (`20261128000000_server_dossier_index`). No incorpora datos ni tablas
nuevas. El historial previo conserva los límites de recuperación documentados en
[el contexto de usuario para staff](./staff-user-dossier.md).
