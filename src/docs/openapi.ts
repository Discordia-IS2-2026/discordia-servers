import { SERVER_NAME_MAX_LENGTH } from '../modules/servers/servers.constants.js';
import { SERVER_TEMPLATE_IDS } from '../modules/servers/servers.templates.js';
import {
  MAX_CHANNEL_PERMISSION_CHANGES,
  MAX_PERMISSIONS_VERSION,
} from '../modules/channels/dtos/batch-channel-permissions.dto.js';
import { MAX_BAN_REASON_LENGTH } from '../modules/bans/dtos/create-ban.dto.js';
import { DEFAULT_BANS_LIMIT, MAX_BANS_LIMIT } from '../modules/bans/dtos/list-bans.dto.js';
import { MAX_REPORT_REASON_LENGTH } from '../modules/reports/dtos/create-report.dto.js';
import {
  MAX_BLOCKED_WORD_LENGTH,
  MAX_BLOCKED_WORDS,
} from '../modules/word-filter/blocked-words.js';
import {
  MAX_MEMBER_TIMEOUT_REASON_LENGTH,
  MEMBER_TIMEOUT_DURATIONS_SECONDS,
} from '../modules/timeouts/member-timeout.js';
import {
  DEFAULT_REPORTS_LIMIT,
  MAX_REPORTS_LIMIT,
} from '../modules/reports/dtos/list-reports.dto.js';
import {
  VALID_PERMISSIONS,
  VALID_DEFAULT_PERMISSIONS,
  permissionsForChannelType,
} from '../modules/roles/permissions.js';
import {
  DEFAULT_MEMBERS_LIMIT,
  MAX_MEMBERS_LIMIT,
} from '../modules/memberships/dtos/list-members.dto.js';
import { MAX_MENTION_IDS } from '../modules/memberships/dtos/resolve-mentions.dto.js';
import { MAX_VISIBILITY_USER_IDS } from '../modules/channels/dtos/channel-visibility.dto.js';
import { MAX_VISIBLE_CHANNEL_IDS } from '../modules/channels/dtos/user-visible-channels.dto.js';
import {
  DEFAULT_STAFF_SERVERS_LIMIT,
  MAX_STAFF_SERVERS_LIMIT,
  MAX_STAFF_SERVERS_QUERY_LENGTH,
} from '../modules/staff/dtos/list-staff-servers.dto.js';
import { MAX_SUSPENSION_REASON_LENGTH } from '../modules/staff/dtos/suspend-server.dto.js';
import { MAX_DELETION_REASON_LENGTH } from '../modules/staff/dtos/delete-staff-server.dto.js';

const errorResponse = (description: string) => ({
  description,
  content: {
    'application/problem+json': { schema: { $ref: '#/components/schemas/ProblemDetails' } },
  },
});

const configurableChannelPermissions = [
  ...new Set([...permissionsForChannelType('TEXT'), ...permissionsForChannelType('VOICE')]),
];

const channelPermissionErrors = {
  '400': errorResponse('UUID o configuración inválida'),
  '401': errorResponse('Identidad ausente o inválida'),
  '403': errorResponse('Requiere owner o ADMINISTRATOR en permisos base'),
  '404': errorResponse('Servidor, canal o rol inexistente; incluye recursos de otro servidor'),
  '405': {
    ...errorResponse('Método no permitido'),
    headers: { Allow: { schema: { type: 'string', enum: ['GET, PUT, DELETE'] } } },
  },
  '409': errorResponse('Un recurso referenciado cambió durante la operación'),
  '500': errorResponse('Error interno'),
};

const statusResponse = (status: string) => ({
  description: status,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['status'],
        properties: { status: { type: 'string', enum: [status] } },
      },
    },
  },
});

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Discordia Servers API',
    version: '0.1.0',
    description:
      'API de servidores, canales e invitaciones. La identidad X-User-Id y la autorización de invitaciones son temporales y no constituyen autenticación ni permisos verificados. Mientras un servidor está suspendido por el staff, toda operación de sus miembros (owner incluido) sobre él responde 403 con detail "server is suspended", después de los chequeos de existencia y permisos habituales.',
  },
  servers: [{ url: '/', description: 'Servidor actual' }],
  tags: [
    { name: 'Servidores' },
    { name: 'Membresías' },
    { name: 'Baneos' },
    { name: 'Auditoría' },
    { name: 'Reportes' },
    { name: 'Palabras prohibidas' },
    { name: 'Emojis personalizados' },
    { name: 'Canales' },
    { name: 'Roles' },
    { name: 'Invitaciones' },
    { name: 'Salud' },
    { name: 'Staff' },
  ],
  paths: {
    '/staff/servers/{serverId}/dossier': {
      get: {
        tags: ['Staff'],
        operationId: 'getStaffServerDossier',
        summary: 'Expediente consolidado de servidor para staff',
        description:
          'Incluye creación, cantidad actual de miembros, reportes de usuario y mensaje en todos sus estados, suspensiones y reactivaciones de plataforma y medidas sobre miembros. Permite investigar servidores suspendidos sin pertenecer a ellos. La actividad se consulta por separado para conservar el expediente si messaging no está disponible.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Expediente del servidor',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/StaffServerDossier' } },
            },
          },
          '400': errorResponse('serverId inválido'),
          '401': errorResponse('JWT ausente, inválido o revocado'),
          '403': errorResponse('Requiere rol staff'),
          '404': errorResponse('El servidor no existe'),
          '405': errorResponse('Método no permitido'),
        },
      },
    },
    '/staff/servers/{serverId}/activity-metrics': {
      get: {
        tags: ['Staff'],
        operationId: 'getStaffServerActivity',
        summary: 'Actividad reciente de mensajería del servidor para staff',
        description:
          'Métricas agregadas por día UTC de canales de texto e hilos, incluido el archivo de actividad conservado. No expone contenidos de mensajes. No exige membresía y permite servidores suspendidos. Se consulta messaging con el token interno; una falla responde 503, nunca actividad cero inventada.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'period',
            in: 'query',
            required: true,
            schema: { type: 'string', enum: ['7d', '30d', '90d'] },
          },
        ],
        responses: {
          '200': {
            description: 'Actividad del período [from, to)',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/StaffServerActivity' } },
            },
          },
          '400': errorResponse('UUID o período inválido'),
          '401': errorResponse('JWT ausente, inválido o revocado'),
          '403': errorResponse('Requiere rol staff'),
          '404': errorResponse('El servidor no existe'),
          '405': errorResponse('Método no permitido'),
          '503': errorResponse('Mensajería no disponible o no configurada'),
        },
      },
    },
    '/staff/users/{userId}/dossier': {
      get: {
        tags: ['Staff'],
        operationId: 'getStaffUserDossier',
        summary: 'Membresías, reportes y medidas de un usuario para el expediente de staff',
        description:
          'Requiere JWT de staff verificado y no revocado. Incluye servidores suspendidos, reportes de usuario y de mensajes del autor en todos sus estados, los últimos 20 ingresos y el historial de medidas. Las medidas sobreviven al borrado de servidor. No consulta la cuenta en users: un UUID sin contexto devuelve listas vacías; el backoffice comprueba la cuenta con GET /admin/users/{userId}/dossier.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'userId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description:
              'Contexto del expediente; listas completas salvo recentJoins (20 más recientes)',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/StaffUserDossier' } },
            },
          },
          '400': errorResponse('userId inválido'),
          '401': errorResponse('JWT ausente, inválido o revocado'),
          '403': errorResponse('Requiere rol staff'),
          '405': errorResponse('Método no permitido'),
        },
      },
    },
    '/servers/{serverId}/channels/{channelId}/permissions/batch': {
      put: {
        tags: ['Canales'],
        operationId: 'batchChannelRolePermissions',
        summary: 'Guardar overrides de varios roles atómicamente con control de versión',
        description:
          'Owner o ADMINISTRATOR por rol asignado. expectedVersion debe coincidir incluso para no-op. Un batch con cambios persistidos incrementa version una vez; no-op no incrementa. Reset equivale a DELETE. Los PUT/DELETE individuales también incrementan ante cambios. 409 CHANNEL_PERMISSIONS_VERSION_CONFLICT requiere recargar, no reintentar ciegamente. Una respuesta perdida puede producir 409 al repetir: no hay deduplicación de peticiones. Sin eventos nuevos ni restricciones jerárquicas administrativas.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'channelId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/BatchChannelPermissionsInput' },
            },
          },
        },
        responses: {
          ...channelPermissionErrors,
          '200': {
            description: 'Snapshot confirmado completo, misma estructura que GET agregado',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ChannelPermissions' } },
            },
          },
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT'] } } },
          },
          '409': errorResponse(
            'Versión desactualizada: code=CHANNEL_PERMISSIONS_VERSION_CONFLICT; agotada: CHANNEL_PERMISSIONS_VERSION_EXHAUSTED; otros conflictos conservan su contrato',
          ),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Se requiere application/json'),
        },
      },
    },
    '/servers/{serverId}/channels/{channelId}/permissions': {
      get: {
        tags: ['Canales'],
        operationId: 'listChannelRolePermissions',
        summary: 'Listar todos los roles y su configuración en el canal',
        description:
          'Owner o miembro real con ADMINISTRATOR por roles asignados. Orden position DESC e id ASC. Incluye roles sin override (configured=false) y configuraciones explícitas vacías (configured=true). availablePermissions informa los permisos configurables para channelType. No escribe datos.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'channelId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        responses: {
          ...channelPermissionErrors,
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '200': {
            description: 'Roles y configuraciones explícitas o heredadas',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ChannelPermissions' } },
            },
          },
        },
      },
    },
    '/servers/{serverId}/channels/{channelId}/permissions/roles/{roleId}': {
      parameters: ['serverId', 'channelId', 'roleId'].map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      })),
      get: {
        tags: ['Canales'],
        operationId: 'getChannelRolePermissions',
        summary: 'Consultar override de rol en un canal',
        description:
          'Owner o ADMINISTRATOR base. Sin configuración devuelve allow=[] y deny=[] sin crear una fila (INHERIT).',
        security: [{ MockUserId: [] }],
        responses: {
          ...channelPermissionErrors,
          '200': {
            description: 'Configuración actual o herencia completa',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ChannelRolePermissions' },
              },
            },
          },
        },
      },
      put: {
        tags: ['Canales'],
        operationId: 'putChannelRolePermissions',
        summary: 'Reemplazar override de rol en un canal',
        description:
          'Owner o miembro real con ADMINISTRATOR por rol asignado. TEXT admite VIEW_CHANNEL, SEND_MESSAGES, MENTION_ROLES, MENTION_EVERYONE, PIN_MESSAGES y MANAGE_MESSAGES; VOICE admite VIEW_CHANNEL, CONNECT_VOICE, SEND_MESSAGES, MENTION_ROLES y MENTION_EVERYONE (el chat de texto del canal de voz). ADMINISTRATOR nunca es un override. Requests incompatibles devuelven 400, sin conversión. Reemplaza ambos arrays, acepta vacío, normaliza duplicados y rechaza intersección. Para cada permiso gana la primera regla explícita del rol de mayor position; INHERIT continúa con roles inferiores. Owner/ADMINISTRATOR por rol hacen bypass.',
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ChannelRolePermissionsInput' },
            },
          },
        },
        responses: {
          ...channelPermissionErrors,
          '200': {
            description: 'Configuración reemplazada',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/ChannelRolePermissions' },
              },
            },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Se requiere application/json'),
        },
      },
      delete: {
        tags: ['Canales'],
        operationId: 'deleteChannelRolePermissions',
        summary: 'Restaurar herencia de un rol en un canal',
        description:
          'Owner o ADMINISTRATOR base. Elimina exclusivamente el override; idempotente si ya está ausente, validando que existan servidor, canal y rol.',
        security: [{ MockUserId: [] }],
        responses: {
          ...channelPermissionErrors,
          '204': { description: 'Herencia restaurada; sin body' },
        },
      },
    },
    '/servers/{serverId}/roles/management-context': {
      get: {
        tags: ['Roles'],
        operationId: 'getRoleManagementContext',
        summary: 'Consultar capacidades de gestión de roles del actor en un servidor',
        description:
          'Owner o miembro real, incluso sin gestión (capacidades false); usuarios ajenos reciben 403. Snapshot serializable sin escrituras, orden position DESC/id ASC. No modifica GET /roles usado por menciones. canEditPermissions contempla jerarquía y privilegios existentes; selectablePermissions delimita el nuevo conjunto y requiredPermissions no puede omitirse al editar. canAssignToEligibleMembers/canRemoveFromEligibleMembers evalúan solo el rol: falta validar destinatario (self, owner, Membership y jerarquía). reorderablePositions son slots posiblemente discontinuos; canReorder exige al menos dos roles movibles. El PUT valida el conjunto completo y cada desplazamiento, no solo el rol arrastrado. Sin caché; mutaciones revalidan todo y pueden devolver 403 por cambios concurrentes.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Contexto administrativo del actor y capacidades por rol',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/RoleManagementContext' },
              },
            },
          },
          '400': errorResponse('serverId debe ser UUID'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Actor ajeno al servidor, salvo owner'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/default-role': {
      put: {
        tags: ['Roles'],
        operationId: 'setServerDefaultRole',
        summary: 'Configurar o quitar el rol para futuros ingresos',
        description:
          'Solo el owner. roleId debe ser un rol existente del mismo servidor, o null para quitar la configuración. No crea roles ni modifica asignaciones existentes ni Server.defaultPermissions. Cada nueva Membership creada por join recibe el predeterminado dentro de la misma transacción; reingresar tras abandonar usa el vigente y un join idempotente no reasigna. La configuración actual también se expone como defaultRoleId en GET roles/management-context. DELETE de roles rechaza el seleccionado con 409 DEFAULT_ROLE_CANNOT_BE_DELETED; la FK también protege SQL directo.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/SetDefaultRole' } },
          },
        },
        responses: {
          '200': {
            description: 'Configuración confirmada; roleId null la desactiva',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/DefaultRole' } },
            },
          },
          '400': errorResponse(
            'UUID/body inválido; roleId requerido, UUID o null, sin campos desconocidos',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo owner; también se rechaza un servidor suspendido'),
          '404': errorResponse('Servidor/rol inexistente o rol de otro servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT'] } } },
          },
          '409': errorResponse('Un recurso referenciado cambió concurrentemente'),
          '413': errorResponse('Body mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/roles/order': {
      put: {
        tags: ['Roles'],
        operationId: 'reorderRoles',
        summary: 'Reordenar la jerarquía completa de roles',
        description:
          'roleIds contiene todos los roles, de mayor a menor jerarquía. Mayor position significa mayor autoridad. Owner puede reordenar todos; ADMINISTRATOR o MANAGE_ROLES por rol asignado solo puede cambiar posiciones estrictamente inferiores a su máximo, sin desplazar roles protegidos. MANAGE_ROLES sin ADMINISTRATOR no puede mover roles que tengan permisos que no posee. Operación atómica serializable.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/ReorderRoles' } },
          },
        },
        responses: {
          '200': {
            description: 'Orden actualizado, mayor jerarquía primero',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/RoleOrder' } } },
          },
          '400': errorResponse('UUID, body o conjunto completo de roles inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Sin autoridad administrativa o cambio de posiciones protegidas'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT'] } } },
          },
          '409': errorResponse('Un recurso referenciado cambió durante la operación'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/roles/{roleId}': {
      delete: {
        tags: ['Roles'],
        operationId: 'deleteRole',
        summary: 'Eliminar un rol y sus asignaciones y overrides',
        description:
          'Owner puede eliminar cualquier rol no predeterminado. ADMINISTRATOR o MANAGE_ROLES por roles asignados requieren jerarquía estrictamente inferior; MANAGE_ROLES también exige que los permisos del rol estén dentro de su alcance. Operación serializable atómica: cascades, compactación sin alterar el orden relativo y un incremento de permissionsVersion por canal con override eliminado. No invalida sesiones realtime.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'roleId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        responses: {
          '204': { description: 'Rol eliminado; sin cuerpo' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'Sin autoridad, jerarquía insuficiente, permisos fuera de alcance o servidor suspendido',
          ),
          '404': errorResponse('Servidor o rol inexistente, o rol ajeno al servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['DELETE'] } } },
          },
          '409': errorResponse(
            'DEFAULT_ROLE_CANNOT_BE_DELETED, CHANNEL_PERMISSIONS_VERSION_EXHAUSTED o recurso referenciado cambiado',
          ),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/roles/{roleId}/members': {
      get: {
        tags: ['Roles'],
        operationId: 'listRoleMembers',
        summary: 'Listar miembros asignados directamente a un rol',
        description:
          'Owner o miembro real con ADMINISTRATOR/MANAGE_ROLES por rol asignado. No exige poder modificar el rol ni una jerarquía superior. Solo MembershipRole directas del servidor, nunca permisos efectivos/defaults. Orden joinedAt ASC, membershipId ASC. Cursor opaco; limit 50 por defecto, máximo 100. total cuenta todas las asignaciones, no solo las posteriores al cursor. Página y total comparten un snapshot transaccional; entre páginas pueden cambiar las asignaciones y el total. No incluye perfiles de Users ni escribe eventos.',
        security: [{ MockUserId: [] }],
        parameters: [
          ...['serverId', 'roleId'].map((name) => ({
            name,
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          })),
          {
            name: 'limit',
            in: 'query',
            required: false,
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_MEMBERS_LIMIT,
              default: DEFAULT_MEMBERS_LIMIT,
            },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description:
              'nextCursor de la página anterior. No requiere que la asignación original siga existiendo.',
            schema: { type: 'string', minLength: 1 },
          },
        ],
        responses: {
          '200': {
            description:
              'Página de asignaciones directas; un rol existente sin miembros devuelve data vacío y total 0',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/RoleMemberList' } },
            },
          },
          '400': errorResponse(
            'UUID, límite o cursor inválido; parámetros desconocidos o repetidos',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere owner o miembro con ADMINISTRATOR/MANAGE_ROLES por roles'),
          '404': errorResponse('Servidor o rol inexistente; incluye rol de otro servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/roles/{roleId}/permissions': {
      put: {
        tags: ['Roles'],
        operationId: 'updateRolePermissions',
        summary: 'Reemplazar los permisos de un rol',
        description:
          'Owner o miembro real con ADMINISTRATOR o MANAGE_ROLES por rol asignado. No-owner solo edita roles estrictamente inferiores a su máximo. ADMINISTRATOR puede conceder todo; MANAGE_ROLES sin ADMINISTRATOR exige que tanto los permisos existentes como los nuevos estén en sus roles/defaults válidos, nunca overrides. Reemplazo completo; [] válido y duplicados normalizados. No permite quitar ADMINISTRATOR del propio rol (incluso owner), ni MANAGE_ROLES del propio rol siendo no-owner. Sin invalidación de sesiones.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'roleId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/UpdateRolePermissions' } },
          },
        },
        responses: {
          '200': {
            description: 'Rol actualizado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Role' } } },
          },
          '400': errorResponse('UUID, body o permiso inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'Sin autoridad administrativa o remoción de ADMINISTRATOR del propio rol',
          ),
          '404': errorResponse('Servidor o rol inexistente; incluye rol de otro servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT'] } } },
          },
          '409': errorResponse('Un recurso referenciado cambió durante la operación'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/members/{membershipId}/roles': {
      get: {
        tags: ['Roles'],
        operationId: 'getMemberRoles',
        summary: 'Consultar roles asignados y capacidades para un destinatario concreto',
        description:
          'Owner o miembro real. Todos los roles del servidor, position DESC/id ASC. Capacidades orientativas evaluadas con la misma política que PUT/DELETE; las mutaciones revalidan en su transacción. Razones: primero falta de gestión, destinatario protegido, jerarquía del rol y permisos fuera de alcance; luego estado ya asignado/no asignado. Un estado sin cambios deshabilita la acción en UI pero PUT/DELETE siguen siendo idempotentes. No modifica asignaciones ni genera eventos.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'membershipId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        responses: {
          '200': {
            description: 'Contexto de asignaciones del miembro',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/MemberRolesContext' },
              },
            },
          },
          '400': errorResponse('serverId o membershipId debe ser UUID'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Actor ajeno al servidor, salvo owner'),
          '404': errorResponse('Servidor o membership inexistente; incluye membership ajena'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/members/{membershipId}/roles/{roleId}': {
      parameters: ['serverId', 'membershipId', 'roleId'].map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      })),
      put: {
        tags: ['Roles'],
        operationId: 'assignMemberRole',
        summary: 'Asignar un rol a un miembro',
        description:
          'Sin body. Idempotente: relación existente devuelve 204. Owner sin restricciones. ADMINISTRATOR o MANAGE_ROLES por rol asignado solo gestiona roles estrictamente inferiores y destinatarios de nivel igual o inferior; nunca sus propias asignaciones ni las del owner. MANAGE_ROLES sin ADMINISTRATOR no puede asignar roles con permisos que no posee en roles/defaults válidos. Recursos del mismo servidor. No emite eventos.',
        security: [{ MockUserId: [] }],
        responses: {
          '204': { description: 'Rol asignado o relación ya existente; sin body' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Sin autoridad o asignación protegida por jerarquía/autogestión'),
          '404': errorResponse(
            'Servidor, membership o rol inexistente; incluye recursos de otro servidor',
          ),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT, DELETE'] } } },
          },
          '409': errorResponse('Un recurso referenciado cambió durante la operación'),
          '500': errorResponse('Error interno'),
        },
      },
      delete: {
        tags: ['Roles'],
        operationId: 'removeMemberRole',
        summary: 'Quitar un rol a un miembro',
        description:
          'Sin body. Idempotente: relación ausente devuelve 204 tras validar recursos y autorización. Misma política que PUT: ADMINISTRATOR o MANAGE_ROLES, rol estrictamente inferior, destinatario igual o inferior, sin autogestión ni gestión del owner. MANAGE_ROLES sin ADMINISTRATOR no puede quitar roles con permisos fuera de su capacidad. Solo elimina esa asignación. No emite eventos.',
        security: [{ MockUserId: [] }],
        responses: {
          '204': { description: 'Asignación eliminada o ya ausente; sin body' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Sin autoridad o asignación protegida por jerarquía/autogestión'),
          '404': errorResponse(
            'Servidor, membership o rol inexistente; incluye recursos de otro servidor',
          ),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT, DELETE'] } } },
          },
          '409': errorResponse('Un recurso referenciado cambió durante la operación'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/roles': {
      get: {
        tags: ['Roles'],
        operationId: 'listRoles',
        summary: 'Listar los roles del servidor (solo miembros)',
        description:
          'Cualquier miembro (o el owner) puede listar los roles, del de mayor jerarquía al de menor (position desc). Lo usa el autocompletado de menciones a roles (CA2) para ofrecer los roles y resolver sus nombres.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Roles del servidor',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['data'],
                  properties: {
                    data: { type: 'array', items: { $ref: '#/components/schemas/Role' } },
                  },
                },
              },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo los miembros del servidor pueden ver sus roles'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Roles'],
        operationId: 'createRole',
        summary: 'Crear un rol',
        description:
          'Owner crea en la posición más alta. Miembros con ADMINISTRATOR o MANAGE_ROLES mediante roles asignados crean inmediatamente debajo de su rol más alto. Renumera atómicamente sin cambiar el orden relativo existente; es la única excepción a posiciones numéricas protegidas. Permisos iniciales vacíos. Transacción serializable con retries; no asigna roles ni emite eventos.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: { 'application/json': { schema: { $ref: '#/components/schemas/CreateRole' } } },
        },
        responses: {
          '201': {
            description: 'Rol creado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Role' } } },
          },
          '400': errorResponse('UUID, nombre o body inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere owner o ADMINISTRATOR/MANAGE_ROLES por rol asignado'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '409': errorResponse('Posiciones agotadas o recurso referenciado modificado'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/staff/servers': {
      get: {
        tags: ['Staff'],
        operationId: 'listPlatformServers',
        summary: 'Listar todos los servidores de la plataforma (solo staff)',
        description:
          'Requiere un access token con rol staff (Authorization: Bearer). El Gateway ya exige el rol en /staff/*; el servicio verifica el JWT, su revocación y el claim rol como segunda barrera, sin confiar en headers inyectados. Ordenado de forma estable por createdAt descendente e id descendente. memberCount y la suspensión vigente se resuelven en la misma consulta.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'q',
            in: 'query',
            required: false,
            description:
              'Filtra por nombre que contenga el texto, sin distinguir mayúsculas. Se recortan espacios; vacío equivale a no filtrar. Los caracteres % y _ se buscan literalmente.',
            schema: { type: 'string', maxLength: MAX_STAFF_SERVERS_QUERY_LENGTH },
          },
          {
            name: 'limit',
            in: 'query',
            required: false,
            description: `Cantidad de servidores por página. Por defecto ${DEFAULT_STAFF_SERVERS_LIMIT}; máximo ${MAX_STAFF_SERVERS_LIMIT}.`,
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_STAFF_SERVERS_LIMIT,
              default: DEFAULT_STAFF_SERVERS_LIMIT,
            },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description:
              'Cursor opaco nextCursor devuelto por la página anterior. Debe reenviarse con el mismo q.',
            schema: { type: 'string', minLength: 1 },
          },
          {
            name: 'status',
            in: 'query',
            required: false,
            description: 'Filtra por estado vigente. Sin valor lista todos.',
            schema: { type: 'string', enum: ['active', 'suspended'] },
          },
        ],
        responses: {
          '200': {
            description: 'Página de servidores de la plataforma',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/StaffServerList' } },
            },
          },
          '400': errorResponse('q, limit, cursor, status o query inválidos'),
          '401': errorResponse('Access token ausente, inválido, vencido o revocado'),
          '403': errorResponse('El access token no tiene rol staff'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/staff/servers/{serverId}': {
      delete: {
        tags: ['Staff'],
        operationId: 'deleteStaffServer',
        summary: 'Eliminar permanentemente un servidor (solo staff)',
        description:
          'Para servidores que incumplen los términos, sin depender de sus administradores. Funciona aunque esté suspendido. Exige el motivo y el nombre exacto. En una transacción Serializable guarda la auditoría (StaffServerDeletion, sin FK al servidor), borra canales y categorías, borra el servidor (membresías, invitaciones, bans, transferencias y suspensiones caen en cascada) y registra server.deleted y un channel.deleted por canal, igual que el borrado del owner; el motivo no viaja en los eventos. Después del commit borra los eventos ya publicados del servidor. Repetirlo responde 404.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/DeleteStaffServer' } },
          },
        },
        responses: {
          '204': { description: 'Servidor eliminado permanentemente' },
          '400': errorResponse('serverId, motivo o nombre de confirmación inválidos'),
          '401': errorResponse('Access token ausente, inválido, vencido o revocado'),
          '403': errorResponse('El access token no tiene rol staff'),
          '404': errorResponse('Servidor inexistente o ya eliminado'),
          '405': errorResponse('Método no permitido'),
          '415': errorResponse('Content-Type distinto de application/json'),
        },
      },
    },
    '/staff/servers/{serverId}/suspend': {
      post: {
        tags: ['Staff'],
        operationId: 'suspendServer',
        summary: 'Suspender un servidor (solo staff)',
        description:
          'Bloquea toda operación de sus miembros (owner incluido) sin borrar membresías ni contenido: los endpoints del servidor responden 403 "server is suspended" y el check interno de membresía 200 { allowed: false }. Guarda el motivo en el historial y registra server.suspended en la outbox (con los channelIds) para cortar WebSockets, salas de voz y suscripciones de tiempo real ya abiertas.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/SuspendServer' } },
          },
        },
        responses: {
          '200': {
            description: 'Servidor suspendido',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/StaffServer' } },
            },
          },
          '400': errorResponse('serverId o motivo inválidos'),
          '401': errorResponse('Access token ausente, inválido, vencido o revocado'),
          '403': errorResponse('El access token no tiene rol staff'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido'),
          '409': errorResponse('El servidor ya está suspendido'),
          '415': errorResponse('Content-Type distinto de application/json'),
        },
      },
    },
    '/staff/servers/{serverId}/reactivate': {
      post: {
        tags: ['Staff'],
        operationId: 'reactivateServer',
        summary: 'Levantar la suspensión de un servidor (solo staff)',
        description:
          'Limpia el estado y cierra la suspensión del historial. Como suspender no borró nada, los miembros recuperan el acceso con sus membresías, canales e invitaciones originales. Registra server.reactivated en la outbox. Sin body.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Servidor activo',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/StaffServer' } },
            },
          },
          '400': errorResponse('serverId inválido'),
          '401': errorResponse('Access token ausente, inválido, vencido o revocado'),
          '403': errorResponse('El access token no tiene rol staff'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido'),
          '409': errorResponse('El servidor no está suspendido'),
        },
      },
    },
    '/staff/servers/{serverId}/suspensions': {
      get: {
        tags: ['Staff'],
        operationId: 'listServerSuspensions',
        summary: 'Historial de suspensiones de un servidor (solo staff)',
        description:
          'Todas las suspensiones, la más reciente primero. La abierta tiene reactivatedAt null.',
        security: [{ StaffBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Historial',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/StaffServerSuspensionList' },
              },
            },
          },
          '400': errorResponse('serverId inválido'),
          '401': errorResponse('Access token ausente, inválido, vencido o revocado'),
          '403': errorResponse('El access token no tiene rol staff'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido'),
        },
      },
    },
    '/servers/{serverId}/permissions': {
      parameters: [
        {
          name: 'serverId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      get: {
        tags: ['Roles'],
        operationId: 'getDefaultPermissions',
        summary: 'Consultar los permisos por defecto de los miembros (CA2)',
        description:
          '`Server.defaultPermissions`: permisos que todo miembro tiene sin necesidad de rol (equivalente al rol @everyone de Discord). Cualquier miembro o el owner puede consultarlos. `actorPermissions` devuelve los permisos efectivos del actor (defaults + roles) para que la UI ofrezca @everyone en el autocompletado solo si tiene MENTION_EVERYONE. Quitar MENTION_ROLES revoca la mención a roles a quien no la tenga además por un rol.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Permisos por defecto del servidor',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DefaultPermissions' },
              },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo los miembros del servidor pueden consultarlos'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PUT'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      put: {
        tags: ['Roles'],
        operationId: 'updateDefaultPermissions',
        summary: 'Reemplazar los permisos por defecto de los miembros (CA2)',
        description:
          'Owner o miembro real con ADMINISTRATOR por rol asignado; MANAGE_ROLES no autoriza esta operación. Reemplazo completo, [] válido. Admite permisos ordinarios y CREATE_INVITES, pero rechaza ADMINISTRATOR y MANAGE_ROLES con 400. Defaults solo se aplican a miembros reales. Conserva las capacidades de menciones.',
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateDefaultPermissions' },
            },
          },
        },
        responses: {
          '200': {
            description: 'Permisos por defecto actualizados',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/DefaultPermissions' },
              },
            },
          },
          '400': errorResponse('UUID, body o permiso inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere owner o ADMINISTRATOR en permisos base'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PUT'] } } },
          },
          '409': errorResponse('Un recurso referenciado cambió durante la operación'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/emojis': {
      parameters: [
        {
          name: 'serverId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      get: {
        tags: ['Emojis personalizados'],
        operationId: 'listServerEmojis',
        summary: 'Listar los emojis personalizados del servidor',
        description:
          'Emojis activos (sin los eliminados), en orden de carga, con la capacidad según el nivel de boost (50 / 100 / 150 / 250 en los niveles 0 a 3) y canManage: si el actor puede cargar y eliminar (owner, MANAGE_EMOJIS o ADMINISTRATOR). Lo ve cualquier miembro y el owner.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Emojis del servidor',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerEmojiList' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('No es miembro, o el servidor está suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido'),
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Emojis personalizados'],
        operationId: 'createServerEmoji',
        summary: 'Cargar un emoji personalizado',
        description:
          'Owner o miembro con MANAGE_EMOJIS o ADMINISTRATOR. El archivo se sube antes con POST /media/presign (purpose emoji: PNG, WebP o GIF de hasta 5 MB) y acá se manda su objectKey. Servers valida el archivo real contra media (no lo que declara el cliente), la capacidad y que el nombre no se repita entre los activos sin distinguir mayúsculas, todo en una transacción Serializable. Si la carga se rechaza después del permiso, el archivo se borra del storage. Un GIF queda animated: true.',
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/CreateServerEmoji' } },
          },
        },
        responses: {
          '201': {
            description: 'Emoji cargado',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerEmoji' } },
            },
          },
          '400': errorResponse('UUID, body, nombre u objectKey inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'Requiere owner, MANAGE_EMOJIS o ADMINISTRATOR, o el servidor está suspendido',
          ),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido'),
          '409': errorResponse('Ya hay un emoji activo con ese nombre (code emoji_name_taken)'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '422': errorResponse(
            'Archivo inexistente, de otro formato o mayor a 5 MB (code emoji_invalid_file), o servidor sin lugar (code emoji_capacity_reached)',
          ),
          '500': errorResponse('Error interno'),
          '503': errorResponse('Media no responde'),
        },
      },
    },
    '/servers/{serverId}/emojis/{emojiId}': {
      parameters: [
        {
          name: 'serverId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
        { name: 'emojiId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      ],
      delete: {
        tags: ['Emojis personalizados'],
        operationId: 'deleteServerEmoji',
        summary: 'Eliminar un emoji personalizado',
        description:
          'Owner o miembro con MANAGE_EMOJIS o ADMINISTRATOR. Baja lógica: deja de listarse, libera el lugar y el nombre, y messaging deja de aceptarlo en mensajes y reacciones nuevos. La imagen queda en el storage para que los mensajes y reacciones anteriores se sigan viendo.',
        security: [{ MockUserId: [] }],
        responses: {
          '204': { description: 'Emoji eliminado' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'Requiere owner, MANAGE_EMOJIS o ADMINISTRATOR, o el servidor está suspendido',
          ),
          '404': errorResponse('Servidor o emoji inexistente (o ya eliminado)'),
          '405': errorResponse('Método no permitido'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/emojis': {
      get: {
        tags: ['Emojis personalizados'],
        operationId: 'resolveEmojis',
        summary: 'Resolver emojis por id para dibujarlos',
        description:
          'Cualquier usuario autenticado. Devuelve nombre, imagen y servidor de hasta 100 ids, incluidos los eliminados (available: false), para que los clientes dibujen mensajes y reacciones con emojis de otros servidores o ya eliminados. Ids inexistentes se omiten.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'ids',
            in: 'query',
            required: true,
            schema: { type: 'string' },
            description: 'UUIDs separados por coma (hasta 100)',
          },
        ],
        responses: {
          '200': {
            description: 'Emojis encontrados',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['emojis'],
                  properties: {
                    emojis: {
                      type: 'array',
                      items: { $ref: '#/components/schemas/ResolvedEmoji' },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('ids ausente, inválido o más de 100'),
          '401': errorResponse('Identidad ausente o inválida'),
          '405': errorResponse('Método no permitido'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/boosts': {
      parameters: [
        {
          name: 'serverId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      get: {
        tags: ['Boosts'],
        operationId: 'getServerBoosts',
        summary: 'Contador de boosts, nivel y beneficios del servidor',
        description:
          'Lo ve cualquier miembro (y el owner). Niveles: 1 con 5 boosts, 2 con 15 y 3 con 30. Beneficios: cupo de emojis (50 / 100 / 150 / 250) y banner personalizado desde el nivel 2. Incluye los boosts activos del actor (para retirarlos). Antes de responder reintenta los cobros pendientes del actor.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Estado de boosts',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerBoosts' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('No es miembro, o el servidor está suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido'),
        },
      },
      post: {
        tags: ['Boosts'],
        operationId: 'boostServer',
        summary: 'Boostear el servidor gastando puntos del saldo',
        description:
          'Sin body. Billing descuenta el precio de un boost (BOOST_PURCHASE) y el boost se suma al contador de forma permanente. El boost que alcanza un umbral sube el nivel (levelChanged). Sin saldo suficiente responde 402 BOOST_INSUFFICIENT_POINTS con pricePoints, balance y missingPoints. Si billing no responde, 503 BOOST_CHARGE_UNAVAILABLE: el boost queda pendiente (no cuenta) y se reintenta con el mismo id en la próxima consulta, sin cobrar dos veces.',
        security: [{ MockUserId: [] }],
        responses: {
          '201': {
            description: 'Boost registrado',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerBoostMutation' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '402': errorResponse(
            'BOOST_INSUFFICIENT_POINTS: saldo insuficiente; incluye pricePoints, balance y missingPoints',
          ),
          '403': errorResponse('No es miembro, o el servidor está suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '503': errorResponse('BOOST_CHARGE_UNAVAILABLE: billing no confirmó el cobro'),
        },
      },
    },
    '/servers/{serverId}/boosts/{boostId}': {
      parameters: [
        {
          name: 'serverId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
        { name: 'boostId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
      ],
      delete: {
        tags: ['Boosts'],
        operationId: 'withdrawServerBoost',
        summary: 'Retirar un boost propio',
        description:
          'Resta el boost del contador sin reembolsar los puntos. Si el servidor cae por debajo de un umbral pierde el nivel; al perder el nivel 2 se quita el banner personalizado y se publica server.updated.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Boost retirado',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerBoostMutation' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('El boost es de otro miembro, o el servidor está suspendido'),
          '404': errorResponse('Servidor o boost activo inexistente'),
          '405': errorResponse('Método no permitido'),
        },
      },
    },
    '/servers/{serverId}/word-filter': {
      parameters: [
        {
          name: 'serverId',
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        },
      ],
      get: {
        tags: ['Palabras prohibidas'],
        operationId: 'getWordFilter',
        summary: 'Consultar las palabras prohibidas del servidor',
        description:
          'Lista de palabras prohibidas (`Server.blockedWords`). Solo el owner o un miembro con un rol ADMINISTRATOR: a los demás miembros no se les revela la lista. Messaging la recibe en check-membership y bloquea los mensajes que contengan alguna como palabra completa, sin distinguir mayúsculas ni tildes.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Lista vigente',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/WordFilter' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere owner o ADMINISTRATOR, o el servidor está suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PUT'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      put: {
        tags: ['Palabras prohibidas'],
        operationId: 'updateWordFilter',
        summary: 'Reemplazar las palabras prohibidas del servidor',
        description:
          'Owner o miembro con un rol ADMINISTRATOR. Reemplaza la lista completa; [] apaga el filtro. Cada palabra se guarda sin espacios externos y en minúsculas, y se deduplica sin distinguir tildes. Si alguna es inválida no se guarda ninguna. La lista nueva se aplica a los mensajes enviados después del commit: check-membership no usa caché. No publica eventos.',
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/UpdateWordFilter' } },
          },
        },
        responses: {
          '200': {
            description: 'Lista actualizada',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/WordFilter' } },
            },
          },
          '400': errorResponse(
            'UUID o body inválido, palabra inválida o más palabras que el máximo',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere owner o ADMINISTRATOR, o el servidor está suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PUT'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}': {
      patch: {
        tags: ['Servidores'],
        operationId: 'updateServer',
        summary: 'Editar la configuración general del servidor (owner o ADMINISTRATOR)',
        description:
          'Edición parcial de name, iconUrl y bannerUrl (SCRUM-53). Debe venir al menos un campo; los ausentes no se tocan y null en iconUrl o bannerUrl quita la imagen. name e iconUrl/bannerUrl usan las mismas reglas que al crear (las URLs se obtienen antes en discordia-media con los purposes server_icon y server_banner). Requiere ser el owner o un miembro con un rol ADMINISTRATOR, la misma regla que la administración de canales. Si algún campo es inválido no se guarda nada. Si el cambio se guarda se registra server.updated en la outbox, en la misma transacción; repetir los valores actuales responde 200 sin evento y sin cambiar updatedAt.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateServerRequest' },
              examples: {
                rename: { value: { name: 'Nuevo nombre' } },
                images: {
                  value: {
                    iconUrl: 'http://localhost:9000/discordia-media/server_icon/uuid.png',
                    bannerUrl: 'http://localhost:9000/discordia-media/server_banner/uuid.webp',
                  },
                },
                removeBanner: { value: { bannerUrl: null } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Servidor con los valores vigentes',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Server' } } },
          },
          '400': errorResponse(
            `UUID, JSON o campos inválidos: cuerpo vacío o con campos desconocidos, name fuera de 1 a ${SERVER_NAME_MAX_LENGTH} caracteres, o iconUrl/bannerUrl que no son null ni una imagen de media con su propio purpose (server_icon o server_banner)`,
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'No es el owner ni tiene ADMINISTRATOR (también si no es miembro), o el servidor está suspendido',
          ),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PATCH, DELETE'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno; se revierte la transacción'),
        },
      },
      delete: {
        tags: ['Servidores'],
        operationId: 'deleteServer',
        summary: 'Eliminar permanentemente un servidor (solo owner)',
        description:
          'Requiere el nombre exacto. Elimina canales, categorías, membresías e invitaciones en una transacción y registra server.deleted y un channel.deleted por canal (con channelCreatedAt). La outbox publica en RabbitMQ con confirmación y reintentos; messaging purga los mensajes al consumir channel.deleted. El 204 no espera esa limpieza remota (consistencia eventual).',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['confirmationName'],
                properties: {
                  confirmationName: {
                    type: 'string',
                    minLength: 1,
                    maxLength: SERVER_NAME_MAX_LENGTH,
                  },
                },
              },
            },
          },
        },
        responses: {
          '204': { description: 'Servidor y dependencias locales eliminados' },
          '400': errorResponse(
            'UUID o confirmación inválidos; el nombre debe coincidir exactamente',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el owner puede eliminar el servidor'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PATCH, DELETE'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno; se revierte la transacción'),
        },
      },
    },
    '/servers/{serverId}/categories/{categoryId}': {
      patch: {
        tags: ['Categorias'],
        operationId: 'reorderCategory',
        summary: 'Reordenar una categoria',
        description:
          'Solo el owner. Persiste la posicion y desplaza las categorias intermedias en una transaccion. Los miembros consultan el nuevo orden mediante GET.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'categoryId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/UpdateCategory' } },
          },
        },
        responses: {
          '200': {
            description: 'Categoria actualizada',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Category' } } },
          },
          '400': errorResponse('Posicion, UUID o cuerpo invalido'),
          '401': errorResponse('Identidad ausente o invalida'),
          '403': errorResponse('Solo el owner puede reordenar'),
          '404': errorResponse('Servidor o categoria inexistente en el servidor'),
          '405': {
            ...errorResponse('Metodo no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PATCH'] } } },
          },
          '413': errorResponse('Cuerpo demasiado grande'),
          '415': errorResponse('Se requiere application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/categories': {
      get: {
        tags: ['Canales'],
        operationId: 'listCategories',
        summary: 'Listar categorías del servidor',
        description:
          'Propietario y miembros pueden consultar categorías, incluso vacías, ordenadas por posición e ID. Combinar con GET de canales: categoryId identifica el grupo y null la sección general.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Categorías del servidor',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Category' } },
              },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('El usuario no pertenece al servidor'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Canales'],
        operationId: 'createCategory',
        summary: 'Crear una categoría',
        description:
          'Solo el propietario. Se agrega al final. Nombre de 1 a 100 caracteres sin espacios externos; único por servidor, distinguiendo mayúsculas.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/CreateCategory' } },
          },
        },
        responses: {
          '201': {
            description: 'Categoría creada',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Category' } } },
          },
          '400': errorResponse('UUID o cuerpo inválidos'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el propietario puede crear categorías'),
          '404': errorResponse('Servidor inexistente'),
          '409': errorResponse('Nombre duplicado o posiciones agotadas'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/internal/emojis': {
      get: {
        tags: ['Emojis personalizados'],
        operationId: 'usableEmojis',
        summary: 'Emojis que un usuario puede usar (interno, messaging)',
        description:
          'Messaging lo llama al enviar o editar un mensaje y al reaccionar, solo si hay emojis personalizados. Devuelve, de los ids pedidos, los activos de un servidor no suspendido del que userId es owner o miembro. Los demás (eliminados, de servidores ajenos) no vienen: messaging los deja como texto en el mensaje y rechaza la reacción.',
        parameters: [
          {
            name: 'ids',
            in: 'query',
            required: true,
            schema: { type: 'string' },
            description: 'UUIDs separados por coma (hasta 100)',
          },
          {
            name: 'userId',
            in: 'query',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Emojis utilizables',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['emojis'],
                  properties: {
                    emojis: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: ['id', 'serverId', 'name', 'animated'],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          serverId: { type: 'string', format: 'uuid' },
                          name: { type: 'string' },
                          animated: { type: 'boolean' },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('ids o userId inválido'),
          '405': errorResponse('Método no permitido'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/internal/channels/{channelId}/membership': {
      get: {
        tags: ['Canales'],
        operationId: 'checkChannelMembership',
        summary: 'Comprobar acceso de un usuario a un canal',
        description:
          'Consulta interna: defaults del servidor unidos a permisos de roles, luego overrides para este canal. Para cada permiso gana la primera regla explícita, ordenando roles por position descendente; INHERIT continúa y sin regla se conserva la base. Owner o ADMINISTRATOR por rol asignado recibe todo el catálogo sin overrides. Un miembro sin roles hereda los defaults; sin Membership devuelve [] salvo owner. allowed equivale a VIEW_CHANNEL. Los permisos base siguen siendo globales, no se filtran por TEXT/VOICE; solo se restringe la configuración de overrides. Consumidores deben comprobar allowed, permiso específico y channelType. No invalida sesiones.',
        security: [],
        parameters: [
          {
            name: 'channelId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'userId',
            in: 'query',
            required: true,
            description: 'Un único UUID; no se admiten parámetros adicionales.',
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description:
              'Permisos actuales y servidor del canal. allowed=false si falta VIEW_CHANNEL, aunque exista Membership.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['allowed', 'serverId', 'channelType', 'permissions', 'blockedWords'],
                  properties: {
                    allowed: {
                      type: 'boolean',
                      description: 'True si y solo si permissions incluye VIEW_CHANNEL.',
                    },
                    blockedWords: {
                      type: 'array',
                      items: { type: 'string' },
                      description:
                        'Palabras prohibidas del servidor (filtro automático). Messaging rechaza con 422 los mensajes que las contengan como palabra completa. Siempre [] si allowed es false.',
                    },
                    serverId: {
                      type: 'string',
                      format: 'uuid',
                      description: 'Servidor al que pertenece el canal.',
                    },
                    channelType: {
                      type: 'string',
                      enum: ['TEXT', 'VOICE', 'THREAD'],
                      description:
                        'Tipo del canal (v2). Voice exige VOICE. THREAD hereda los overrides y defaults del canal padre.',
                    },
                    permissions: {
                      type: 'array',
                      items: { type: 'string', enum: [...VALID_PERMISSIONS] },
                      description:
                        'Base de defaults y roles; para cada permiso prevalece el override explícito de mayor jerarquía. Owner o ADMINISTRATOR por rol recibe todo el catálogo. Puede ser no vacío con allowed=false. Con un aislamiento vigente no trae SEND_MESSAGES, MENTION_ROLES, MENTION_EVERYONE ni PIN_MESSAGES; MANAGE_MESSAGES se conserva. Messaging exige MANAGE_MESSAGES (o ADMINISTRATOR) para eliminar mensajes ajenos.',
                    },
                    timedOutUntil: {
                      type: 'string',
                      format: 'date-time',
                      description:
                        'Solo presente mientras el usuario está aislado temporalmente (campo aditivo: ausente = no aislado). Voice no lo deja publicar audio; messaging rechaza el envío. El owner nunca lo trae.',
                    },
                    serverName: {
                      type: 'string',
                      description:
                        'Nombre del servidor. Solo si allowed (campo aditivo). Messaging lo guarda al reenviar un mensaje mostrando su origen.',
                    },
                    channelName: {
                      type: 'string',
                      description:
                        'Nombre del canal (o del hilo). Solo si allowed (campo aditivo). Messaging lo guarda al reenviar un mensaje mostrando su origen.',
                    },
                    parentChannelId: {
                      type: 'string',
                      format: 'uuid',
                      description:
                        'Solo en hilos (channelType THREAD): el canal del que salió (campo aditivo; ausente fuera de un hilo). Messaging lo reenvía en message.created para que Notifications le aplique al hilo las preferencias de notificación de ese canal.',
                    },
                  },
                },
                examples: {
                  member: {
                    value: {
                      allowed: true,
                      serverId: '11111111-1111-4111-8111-111111111111',
                      channelType: 'VOICE',
                      permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'CONNECT_VOICE'],
                      blockedWords: ['spoiler'],
                      serverName: 'Discordia',
                      channelName: 'general',
                    },
                  },
                  outsider: {
                    value: {
                      allowed: false,
                      serverId: '11111111-1111-4111-8111-111111111111',
                      channelType: 'VOICE',
                      permissions: [],
                      blockedWords: [],
                    },
                  },
                  noViewPermission: {
                    value: {
                      allowed: false,
                      serverId: '11111111-1111-4111-8111-111111111111',
                      channelType: 'TEXT',
                      permissions: ['SEND_MESSAGES'],
                      blockedWords: [],
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('UUID o query inválidos'),
          '404': errorResponse('Canal o servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/internal/users/{userId}/visible-channels': {
      post: {
        tags: ['Canales'],
        operationId: 'listUserVisibleChannels',
        summary: 'Comprobar qué canales de una lista puede ver un usuario',
        description:
          'Consulta interna en lote para Notifications (no leídos e historial sin canales privados): devuelve los `channelIds` pedidos en los que el usuario tiene VIEW_CHANNEL, con las mismas reglas que /internal/channels/{channelId}/visibility (owner y ADMINISTRATOR por rol ven todo; sin Membership no se ve; con el servidor suspendido no se ve; un hilo se ve si se ve su canal padre). Los canales pueden ser de varios servidores. Los ids se deduplican y se devuelven en minúscula, en el orden pedido; los que no existen no aparecen. Si INTERNAL_SERVICE_TOKEN está configurado exige x-internal-token, como el resto de /internal/*.',
        security: [],
        parameters: [
          {
            name: 'userId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['channelIds'],
                properties: {
                  channelIds: {
                    type: 'array',
                    maxItems: MAX_VISIBLE_CHANNEL_IDS,
                    items: { type: 'string', format: 'uuid' },
                    description: `Hasta ${MAX_VISIBLE_CHANNEL_IDS} ids distintos por request (cabe en el límite de 16 KiB del body).`,
                  },
                },
              },
              examples: {
                batch: {
                  value: {
                    channelIds: [
                      '33333333-3333-4333-8333-333333333333',
                      '66666666-6666-4666-8666-666666666666',
                    ],
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Los canales pedidos que el usuario puede ver.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['userId', 'visibleChannelIds'],
                  properties: {
                    userId: { type: 'string', format: 'uuid' },
                    visibleChannelIds: {
                      type: 'array',
                      items: { type: 'string', format: 'uuid' },
                      description: 'Subconjunto de channelIds con VIEW_CHANNEL.',
                    },
                  },
                },
                examples: {
                  batch: {
                    value: {
                      userId: '44444444-4444-4444-8444-444444444444',
                      visibleChannelIds: ['33333333-3333-4333-8333-333333333333'],
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('UUID o body inválidos'),
          '401': errorResponse('x-internal-token ausente o inválido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Se requiere application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/internal/channels/{channelId}/visibility': {
      post: {
        tags: ['Canales'],
        operationId: 'checkChannelVisibility',
        summary: 'Comprobar qué usuarios pueden ver un canal',
        description:
          'Consulta interna en lote para Notifications: devuelve los `userIds` pedidos que tienen VIEW_CHANNEL en el canal, con las mismas reglas que /internal/channels/{channelId}/membership (owner y ADMINISTRATOR por rol ven todo; sin Membership no se ve; con el servidor suspendido nadie lo ve). Los ids se deduplican y se devuelven en minúscula, en el orden pedido; los que no son miembros simplemente no aparecen. Si INTERNAL_SERVICE_TOKEN está configurado exige x-internal-token, como el resto de /internal/*.',
        security: [],
        parameters: [
          {
            name: 'channelId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['userIds'],
                properties: {
                  userIds: {
                    type: 'array',
                    maxItems: MAX_VISIBILITY_USER_IDS,
                    items: { type: 'string', format: 'uuid' },
                    description: `Hasta ${MAX_VISIBILITY_USER_IDS} ids distintos por request (cabe en el límite de 16 KiB del body).`,
                  },
                },
              },
              examples: {
                batch: {
                  value: {
                    userIds: [
                      '44444444-4444-4444-8444-444444444444',
                      '55555555-5555-4555-8555-555555555555',
                    ],
                  },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Los usuarios pedidos que pueden ver el canal.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['channelId', 'serverId', 'visibleUserIds'],
                  properties: {
                    channelId: { type: 'string', format: 'uuid' },
                    serverId: {
                      type: 'string',
                      format: 'uuid',
                      description: 'Servidor al que pertenece el canal.',
                    },
                    visibleUserIds: {
                      type: 'array',
                      items: { type: 'string', format: 'uuid' },
                      description: 'Subconjunto de userIds con VIEW_CHANNEL.',
                    },
                  },
                },
                examples: {
                  batch: {
                    value: {
                      channelId: '33333333-3333-4333-8333-333333333333',
                      serverId: '11111111-1111-4111-8111-111111111111',
                      visibleUserIds: ['44444444-4444-4444-8444-444444444444'],
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('UUID o body inválidos'),
          '401': errorResponse('x-internal-token ausente o inválido'),
          '404': errorResponse('Canal o servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Se requiere application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/internal/servers/{serverId}/mentions': {
      get: {
        tags: ['Membresías'],
        operationId: 'resolveMentionedMembers',
        summary: 'Resolver menciones (usuarios, roles y @everyone) contra el servidor',
        description:
          'Consulta interna para Messaging. `userIds` devuelve la intersección con los miembros reales del servidor (el owner incluido, porque también tiene Membership); los ids inexistentes o ajenos se filtran. `roleIds` (CA2, `<@&roleId>`) solo se aceptan si el autor del mensaje (`x-user-id`) tiene MENTION_ROLES — permiso que todo miembro tiene por defecto (`Server.defaultPermissions`) y el moderador puede quitar — y si el rol pertenece al servidor; los roles aceptados se expanden a sus miembros. `everyone=true` (CA3, `@everyone`) solo se acepta si el actor tiene MENTION_EVERYONE (opt-in: owner/ADMINISTRATOR o un rol que lo conceda) y se expande a todos los miembros del servidor. Sin identidad, sin permiso o con roles ajenos las menciones especiales no se expanden (fail-soft, nunca 403): el token queda como texto plano. El conjunto expandido (usuarios pedidos, después roles y por último `@everyone`, sin repetidos) se acota a MAX_RESOLVED_MENTION_USERS. Sin autenticación entre servicios por ahora: debe quedar restringida a la red interna y no exponerse mediante el Gateway público.',
        security: [],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'userIds',
            in: 'query',
            required: false,
            description: `Lista separada por comas de UUID, sin repetidos. Hasta ${MAX_MENTION_IDS} ids. Al menos uno de userIds, roleIds o everyone es obligatorio.`,
            schema: { type: 'string', minLength: 36 },
          },
          {
            name: 'roleIds',
            in: 'query',
            required: false,
            description: `Lista separada por comas de UUID de roles del servidor, sin repetidos. Hasta ${MAX_MENTION_IDS} ids. Requiere que el actor pueda mencionar roles.`,
            schema: { type: 'string', minLength: 36 },
          },
          {
            name: 'everyone',
            in: 'query',
            required: false,
            description:
              'Si vale exactamente `true`, el content menciona a todo el servidor (CA3). Requiere MENTION_EVERYONE; sin el permiso se devuelve everyone=false y no se expande. Cualquier otro valor es 400.',
            schema: { type: 'string', enum: ['true'] },
          },
          {
            name: 'x-user-id',
            in: 'header',
            required: false,
            description:
              'Autor del mensaje. Opcional para menciones de usuario; necesario para expandir roles o @everyone. Un valor inválido se ignora.',
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description:
              'Usuarios a notificar, roles aceptados y si @everyone fue aceptado. Cualquiera de las listas puede quedar vacía.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['userIds', 'roleIds', 'everyone'],
                  properties: {
                    userIds: {
                      type: 'array',
                      items: { type: 'string', format: 'uuid' },
                      description:
                        'Usuarios pedidos que son miembros + miembros de los roles aceptados + todos los miembros si @everyone fue aceptado.',
                    },
                    roleIds: {
                      type: 'array',
                      items: { type: 'string', format: 'uuid' },
                      description: 'Roles que existen en el servidor y el actor puede mencionar.',
                    },
                    everyone: {
                      type: 'boolean',
                      description:
                        'true si el token @everyone fue aceptado (el actor tiene MENTION_EVERYONE).',
                    },
                  },
                },
                examples: {
                  someMembers: {
                    value: {
                      userIds: ['22222222-2222-4222-8222-222222222222'],
                      roleIds: [],
                      everyone: false,
                    },
                  },
                  roleExpanded: {
                    value: {
                      userIds: ['22222222-2222-4222-8222-222222222222'],
                      roleIds: ['77777777-7777-4777-8777-777777777777'],
                      everyone: false,
                    },
                  },
                  everyoneExpanded: {
                    value: {
                      userIds: [
                        '22222222-2222-4222-8222-222222222222',
                        '44444444-4444-4444-8444-444444444444',
                      ],
                      roleIds: [],
                      everyone: true,
                    },
                  },
                  none: { value: { userIds: [], roleIds: [], everyone: false } },
                },
              },
            },
          },
          '400': errorResponse('serverId, userIds, roleIds, everyone o query inválidos'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/livez': {
      get: {
        tags: ['Salud'],
        operationId: 'liveness',
        summary: 'Comprobar que la API está activa',
        responses: { '200': statusResponse('ok') },
      },
    },
    '/readyz': {
      get: {
        tags: ['Salud'],
        operationId: 'readiness',
        summary: 'Comprobar la conexión con PostgreSQL',
        responses: { '200': statusResponse('ready'), '503': statusResponse('not ready') },
      },
    },
    '/servers': {
      post: {
        tags: ['Servidores'],
        operationId: 'createServer',
        summary: 'Crear un servidor',
        description: `Crea atómicamente el servidor, la membresía del owner y la estructura inicial de la plantilla elegida (template). Sin template (o custom) crea general (TEXT) y general-voice (VOICE) sin categoría; gaming, friends, study y school crean categorías con sus canales. El nombre se guarda sin espacios externos y admite hasta ${SERVER_NAME_MAX_LENGTH} caracteres por decisión del equipo. iconUrl es una referencia opcional ya obtenida desde el servicio de media con el purpose server_icon (MEDIA_PUBLIC_BASE_URL/server_icon/<uuid>.<jpeg|png|webp>, JPEG, PNG o WebP de hasta 5 MB); una URL de otro purpose da 400. El cuerpo admite hasta 16 KiB.`,
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateServer' },
              examples: {
                withoutIcon: { value: { name: 'Mi servidor' } },
                withIcon: {
                  value: {
                    name: 'Mi servidor',
                    iconUrl:
                      'http://localhost:9000/discordia-media/server_icon/0f8fad5b-d9cb-469f-a165-70867728950e.png',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Servidor creado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Server' } } },
          },
          '400': errorResponse(
            `JSON o campos inválidos; el nombre debe contener entre 1 y ${SERVER_NAME_MAX_LENGTH} caracteres e iconUrl debe ser null o una imagen de media con el purpose server_icon`,
          ),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/common/{userId}': {
      get: {
        tags: ['Servidores'],
        operationId: 'listCommonServers',
        summary: 'Listar servidores en común con otro usuario',
        description:
          'Devuelve únicamente los servidores activos donde el usuario autenticado y userId son miembros. No expone la lista completa de servidores del otro usuario. Si no comparten ninguno, data queda vacío. Los servidores suspendidos se excluyen.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'userId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Intersección de servidores activos entre ambos usuarios',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/CommonServersResponse' },
              },
            },
          },
          '400': errorResponse('userId inválido'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/templates': {
      get: {
        tags: ['Servidores'],
        operationId: 'listServerTemplates',
        summary: 'Listar las plantillas para crear un servidor',
        description:
          'Catálogo fijo de plantillas que acepta POST /servers en template: textos de la tarjeta y las categorías y canales que crea cada una. Orden de presentación: custom primero. No depende del usuario ni de la base, pero requiere identidad como el resto de /servers.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Plantillas disponibles',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerTemplateList' } },
            },
          },
          '401': errorResponse('X-User-Id ausente o inválido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
        },
      },
    },
    '/servers/me': {
      get: {
        tags: ['Servidores'],
        operationId: 'listCurrentUserServers',
        summary: 'Listar los servidores del usuario actual',
        description:
          'Obtiene únicamente los servidores vinculados al usuario autenticado mediante Membership. Se ordenan por fecha de incorporación ascendente y serverId ascendente. Esta consulta no tiene paginación por decisión del alcance actual.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Listado de servidores; data queda vacío si no existen memberships',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ServerList' } },
            },
          },
          '401': errorResponse('X-User-Id ausente o inválido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/members/me': {
      delete: {
        tags: ['Membresías'],
        operationId: 'leaveServer',
        summary: 'Abandonar un servidor',
        description:
          'Elimina atómicamente la Membership del usuario actual, cancela su transferencia de ownership PENDING como destinatario si existe y registra membership.revoked en la outbox. Es idempotente: si ya no pertenece devuelve leftNow=false sin efectos. El owner debe transferir ownership o eliminar el servidor. Las nuevas consultas de canales pierden autorización de inmediato; Servers publica la outbox, pero Messaging todavía debe limitar la desconexión de WebSockets al servidor afectado.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description:
              'Resultado idempotente: leftNow=true solo cuando esta solicitud eliminó la Membership.',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/LeaveServerResponse' },
                examples: {
                  left: {
                    value: { serverId: '11111111-1111-4111-8111-111111111111', leftNow: true },
                  },
                  alreadyAbsent: {
                    value: {
                      serverId: '11111111-1111-4111-8111-111111111111',
                      leftNow: false,
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('serverId inválido'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '404': errorResponse('Servidor inexistente'),
          '409': errorResponse(
            'El owner debe transferir ownership o eliminar el servidor antes de abandonarlo',
          ),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['DELETE'] } } },
          },
          '500': errorResponse('Error interno; se revierte la transacción'),
        },
      },
    },
    '/servers/{serverId}/members/{membershipId}': {
      delete: {
        tags: ['Membresías'],
        operationId: 'kickServerMember',
        summary: 'Expulsar a un miembro sin banearlo',
        description:
          'Owner o miembro con un rol ADMINISTRATOR. El administrador solo puede expulsar miembros de jerarquía estrictamente inferior. No permite expulsarse ni expulsar al owner. Elimina la Membership y sus asignaciones, cancela transferencias pendientes del destinatario y registra membership.revoked con reason KICKED, todo en una transacción Serializable. No crea un ban: permite volver por invitación. Una Membership inexistente devuelve 404, incluso después de un DELETE exitoso; un reintento antiguo no afecta una nueva Membership del mismo usuario.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'membershipId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '204': { description: 'Miembro expulsado. Sin cuerpo.' },
          '400': errorResponse('UUID inválido o intento de autoexpulsión'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Sin autoridad de moderación o jerarquía igual o superior'),
          '404': errorResponse('Servidor o Membership inexistente o ajena al servidor'),
          '409': errorResponse('OWNER_CANNOT_BE_KICKED o servidor suspendido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['DELETE'] } } },
          },
          '500': errorResponse('Error interno; todos los cambios se revierten'),
        },
      },
    },
    '/servers/{serverId}/members/me/timeout': {
      get: {
        tags: ['Membresías'],
        operationId: 'getMyMemberTimeout',
        summary: 'Consultar mi aislamiento temporal en un servidor',
        description:
          'Para cualquier miembro del servidor (el owner también tiene Membership), igual que la lista de miembros. Devuelve el fin del aislamiento vigente del usuario autenticado, o null si no está aislado o ya venció. El owner nunca figura aislado. Sirve para que el cliente muestre "Aislado hasta …" sin paginar miembros ni deducirlo de la falta de SEND_MESSAGES (que también ocurre en canales de solo lectura).',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Aislamiento propio vigente, o null.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/MyMemberTimeout' } },
            },
          },
          '400': errorResponse('serverId inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'El usuario no es miembro del servidor, o el servidor está suspendido (detail "server is suspended")',
          ),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/members/{membershipId}/timeout': {
      put: {
        tags: ['Membresías'],
        operationId: 'timeOutServerMember',
        summary: 'Aislar temporalmente a un miembro',
        description:
          'Owner o miembro con un rol ADMINISTRATOR (misma política que kick y ban). El administrador solo puede aislar miembros de jerarquía estrictamente inferior. No permite aislarse, aislar al owner ni aislar a un miembro con ADMINISTRATOR. Mientras dure, check-membership y el listado de canales quitan SEND_MESSAGES, MENTION_ROLES, MENTION_EVERYONE y PIN_MESSAGES (MANAGE_MESSAGES se conserva) y check-membership agrega timedOutUntil (voice no deja publicar audio). Volver a aislar reemplaza until (upsert). El aislamiento va por usuario: irse y volver al servidor no lo levanta. Registra member.timeout.updated y un member.timeout.expired diferido hasta until, todo en una transacción Serializable.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'membershipId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/SetMemberTimeout' } },
          },
        },
        responses: {
          '200': {
            description: 'Miembro aislado hasta until.',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/MemberTimeout' } },
            },
          },
          '400': errorResponse(
            'UUID inválido, body inválido, durationSeconds fuera de la lista o intento de aislarse',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'Sin autoridad de moderación, jerarquía igual o superior, o servidor suspendido (detail "server is suspended")',
          ),
          '404': errorResponse('Servidor o Membership inexistente o ajena al servidor'),
          '409': errorResponse('OWNER_CANNOT_BE_TIMED_OUT o ADMINISTRATOR_CANNOT_BE_TIMED_OUT'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT, DELETE'] } } },
          },
          '415': errorResponse('Content-Type distinto de application/json'),
          '500': errorResponse('Error interno; todos los cambios se revierten'),
        },
      },
      delete: {
        tags: ['Membresías'],
        operationId: 'liftServerMemberTimeout',
        summary: 'Levantar el aislamiento temporal de un miembro',
        description:
          'Misma autoridad que para aislar (se permite levantárselo a un ADMINISTRATOR que recibió el rol después de que lo aislaran). Idempotente: responde 204 aunque no estuviera aislado o ya hubiera vencido. Los permisos vuelven en el acto. Solo registra member.timeout.updated (until null) si había un aislamiento vigente.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'membershipId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '204': { description: 'El miembro no queda aislado. Sin cuerpo.' },
          '400': errorResponse('UUID inválido o intento sobre uno mismo'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse(
            'Sin autoridad de moderación, jerarquía igual o superior, o servidor suspendido (detail "server is suspended")',
          ),
          '404': errorResponse('Servidor o Membership inexistente o ajena al servidor'),
          '409': errorResponse('OWNER_CANNOT_BE_TIMED_OUT'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PUT, DELETE'] } } },
          },
          '500': errorResponse('Error interno; todos los cambios se revierten'),
        },
      },
    },
    '/servers/{serverId}/members': {
      get: {
        tags: ['Membresías'],
        operationId: 'listServerMembers',
        summary: 'Listar miembros de un servidor',
        description:
          'Disponible para el owner y los miembros autenticados del servidor. Devuelve metadatos de Membership ordenados de forma estable por joinedAt e id. El owner aparece porque también posee una Membership. No incluye nombres, avatares, email ni otros datos de perfil pertenecientes a Users.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'limit',
            in: 'query',
            required: false,
            description: `Cantidad de miembros por página. Por defecto ${DEFAULT_MEMBERS_LIMIT}; máximo ${MAX_MEMBERS_LIMIT}.`,
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_MEMBERS_LIMIT,
              default: DEFAULT_MEMBERS_LIMIT,
            },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description: 'Cursor opaco nextCursor devuelto por la página anterior.',
            schema: { type: 'string', minLength: 1 },
          },
        ],
        responses: {
          '200': {
            description: 'Página de Memberships del servidor',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/MemberList' } },
            },
          },
          '400': errorResponse('UUID, limit, cursor o query inválidos'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('El usuario autenticado no pertenece al servidor'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/audit-log': {
      get: {
        tags: ['Auditoría'],
        operationId: 'listServerAuditLog',
        summary: 'Consultar el registro de auditoría de moderación del servidor',
        description:
          'Requiere propietario o miembro con ADMINISTRATOR. Incluye baneos, expulsiones, aislamientos y sus levantamientos, también de antiguos miembros. Filtra por action, actorId y userId. Orden estable por occurredAt e id, descendente por defecto o ascendente con order=asc. Reutiliza el historial de expedientes; no registra inicios de sesión ni reportes como sanciones.',
        security: [{ AccessBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'limit',
            in: 'query',
            schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
          },
          {
            name: 'cursor',
            in: 'query',
            schema: { type: 'string', minLength: 1 },
            description: 'nextCursor de la página anterior.',
          },
          {
            name: 'action',
            in: 'query',
            schema: {
              type: 'string',
              enum: [
                'SERVER_BANNED',
                'SERVER_UNBANNED',
                'SERVER_KICKED',
                'TIMEOUT_APPLIED',
                'TIMEOUT_REMOVED',
              ],
            },
          },
          {
            name: 'actorId',
            in: 'query',
            schema: { type: 'string' },
            description:
              'UUID del responsable; none selecciona acciones sin responsable registrado.',
          },
          {
            name: 'userId',
            in: 'query',
            schema: { type: 'string', format: 'uuid' },
            description: 'Usuario afectado.',
          },
          {
            name: 'order',
            in: 'query',
            schema: { type: 'string', enum: ['asc', 'desc'], default: 'desc' },
          },
        ],
        responses: {
          '200': {
            description: 'Acciones de moderación con responsable, destinatario y fecha.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['data', 'nextCursor'],
                  properties: {
                    nextCursor: { type: 'string', nullable: true },
                    data: {
                      type: 'array',
                      items: {
                        type: 'object',
                        required: [
                          'id',
                          'action',
                          'actorId',
                          'userId',
                          'occurredAt',
                          'reason',
                          'until',
                        ],
                        properties: {
                          id: { type: 'string', format: 'uuid' },
                          action: {
                            type: 'string',
                            enum: [
                              'SERVER_BANNED',
                              'SERVER_UNBANNED',
                              'SERVER_KICKED',
                              'TIMEOUT_APPLIED',
                              'TIMEOUT_REMOVED',
                            ],
                          },
                          actorId: { type: 'string', format: 'uuid', nullable: true },
                          userId: { type: 'string', format: 'uuid' },
                          occurredAt: { type: 'string', format: 'date-time' },
                          reason: { type: 'string', nullable: true },
                          until: { type: 'string', format: 'date-time', nullable: true },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('UUID, limit, cursor o query inválidos'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Sin permiso de moderación o servidor suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Método no permitido; solo GET'),
        },
      },
    },
    '/servers/{serverId}/audit-log/participants': {
      get: {
        tags: ['Auditoría'],
        operationId: 'getAuditLogParticipants',
        summary: 'Listar responsables y afectados de todo el historial',
        description:
          'Mismos permisos que el registro. Devuelve IDs únicos de todas las acciones del servidor, independientemente de la página y de los filtros. Incluye antiguos miembros y responsables no registrados (null).',
        security: [{ AccessBearer: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'IDs para los selectores de responsable y afectado.',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['actorIds', 'userIds'],
                  properties: {
                    actorIds: {
                      type: 'array',
                      uniqueItems: true,
                      items: { type: 'string', format: 'uuid', nullable: true },
                    },
                    userIds: {
                      type: 'array',
                      uniqueItems: true,
                      items: { type: 'string', format: 'uuid' },
                    },
                  },
                },
              },
            },
          },
          '400': errorResponse('UUID o query inválidos'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Sin permiso de moderación o servidor suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': errorResponse('Solo GET'),
        },
      },
    },
    '/servers/{serverId}/bans': {
      get: {
        tags: ['Baneos'],
        operationId: 'listServerBans',
        summary: 'Listar baneos de un servidor',
        description:
          'Requiere moderar el servidor: el owner o un miembro con un rol que tenga ADMINISTRATOR (RoleBanPermissionChecker). Ordenado de forma estable por createdAt e id.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'limit',
            in: 'query',
            required: false,
            description: `Cantidad de baneos por página. Por defecto ${DEFAULT_BANS_LIMIT}; máximo ${MAX_BANS_LIMIT}.`,
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_BANS_LIMIT,
              default: DEFAULT_BANS_LIMIT,
            },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description: 'Cursor opaco nextCursor devuelto por la página anterior.',
            schema: { type: 'string', minLength: 1 },
          },
        ],
        responses: {
          '200': {
            description: 'Página de baneos del servidor',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/BanList' } },
            },
          },
          '400': errorResponse('UUID, limit, cursor o query inválidos'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('Sin permiso para ver los baneos del servidor'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Baneos'],
        operationId: 'banServerMember',
        summary: 'Banear a un usuario del servidor',
        description:
          'Requiere moderar el servidor: el owner, o un miembro con un rol que tenga ADMINISTRATOR. Un administrador solo banea a quien tenga un rol más alto estrictamente menor que el suyo (sin roles cuenta como el más bajo); si no, 403 con detail "target has an equal or higher role", que también recibe al intentar banear al owner. Los roles se leen en la misma transacción que el ban. Nadie puede banearse a sí mismo (400) y el owner no puede ser baneado (409). En una transacción serializable crea el ServerBan, elimina la Membership si existe, cancela la transferencia de ownership PENDING hacia el usuario y registra membership.revoked con reason BANNED (solo si existía Membership). Mientras el ban exista, el usuario no puede unirse con ninguna invitación. Es idempotente: si el usuario ya estaba baneado devuelve 200 con el ban existente, sin efectos ni eventos.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateBan' },
              examples: {
                withReason: {
                  value: { userId: '22222222-2222-4222-8222-222222222222', reason: 'spam' },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Ban creado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Ban' } } },
          },
          '200': {
            description: 'El usuario ya estaba baneado; se devuelve el ban existente sin cambios',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Ban' } } },
          },
          '400': errorResponse('UUID, cuerpo inválido o intento de auto-ban'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse(
            'Sin permiso para banear en el servidor, o el objetivo tiene un rol igual o superior al del actor',
          ),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '409': errorResponse('El owner del servidor no puede ser baneado'),
          '413': errorResponse('Cuerpo demasiado grande'),
          '415': errorResponse('Content-Type distinto de application/json'),
          '500': errorResponse('Error interno; se revierte la transacción'),
        },
      },
    },
    '/servers/{serverId}/bans/{userId}': {
      delete: {
        tags: ['Baneos'],
        operationId: 'revokeServerBan',
        summary: 'Revocar el baneo de un usuario',
        description:
          'Requiere moderar el servidor: el owner o un miembro con un rol que tenga ADMINISTRATOR, sin importar quién creó el ban. Elimina el ServerBan: el usuario puede volver a unirse con una invitación válida, pero no se lo re-agrega automáticamente. No genera eventos.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'userId',
            in: 'path',
            required: true,
            description: 'Usuario baneado.',
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '204': { description: 'Ban revocado' },
          '400': errorResponse('serverId o userId inválidos'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('Sin permiso para revocar baneos en el servidor'),
          '404': errorResponse('Servidor inexistente o el usuario no está baneado'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['DELETE'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/reports': {
      get: {
        tags: ['Reportes'],
        operationId: 'listServerReports',
        summary: 'Listar reportes de un servidor',
        description:
          'Requiere revisar reportes: el owner o un miembro con un rol que tenga ADMINISTRATOR (RoleReportPermissionChecker; la lista de permisos está en REPORT_REVIEW_PERMISSIONS). Filtra por status (PENDING por defecto) y ordena del más nuevo al más viejo por createdAt e id. Un servidor suspendido responde 403.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'status',
            in: 'query',
            required: false,
            schema: {
              type: 'string',
              enum: ['PENDING', 'RESOLVED', 'DISMISSED'],
              default: 'PENDING',
            },
          },
          {
            name: 'limit',
            in: 'query',
            required: false,
            description: `Cantidad de reportes por página. Por defecto ${DEFAULT_REPORTS_LIMIT}; máximo ${MAX_REPORTS_LIMIT}.`,
            schema: {
              type: 'integer',
              minimum: 1,
              maximum: MAX_REPORTS_LIMIT,
              default: DEFAULT_REPORTS_LIMIT,
            },
          },
          {
            name: 'cursor',
            in: 'query',
            required: false,
            description: 'Cursor opaco nextCursor devuelto por la página anterior.',
            schema: { type: 'string', minLength: 1 },
          },
        ],
        responses: {
          '200': {
            description: 'Página de reportes del servidor',
            headers: {
              'Cache-Control': { schema: { type: 'string', enum: ['private, no-store'] } },
            },
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/ReportList' } },
            },
          },
          '400': errorResponse('UUID, status, limit, cursor o query inválidos'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('Sin permiso para revisar reportes, o servidor suspendido'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Reportes'],
        operationId: 'createServerReport',
        summary: 'Reportar un mensaje o un usuario del servidor',
        description:
          'Cualquier miembro. Un reporte de usuario exige que el objetivo sea miembro del servidor. Un reporte de mensaje lo busca en discordia-messaging (GET /internal/messages/{messageId}), exige que sea de un canal de este servidor que quien reporta pueda ver (si no, 404, sin confirmar que existe) y guarda una copia del texto. Nadie se reporta a sí mismo ni a un mensaje propio (400). A lo sumo un reporte PENDING por miembro y contenido: repetirlo responde 409 con code REPORT_ALREADY_PENDING (índice parcial en la base, así dos envíos simultáneos dejan uno solo). En la misma transacción registra report.created con los ids de quienes pueden revisar, para el aviso en tiempo real; el evento no lleva ni el motivo ni el texto.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateReport' },
              examples: {
                message: {
                  value: {
                    targetType: 'MESSAGE',
                    messageId: '6b1f8a40-b7f1-11f0-8de9-0242ac120002',
                    reason: 'Insultos a otro miembro',
                  },
                },
                user: {
                  value: {
                    targetType: 'USER',
                    userId: '22222222-2222-4222-8222-222222222222',
                    reason: 'Spam por mensaje directo',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Reporte creado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Report' } } },
          },
          '400': errorResponse('UUID o cuerpo inválido, motivo vacío, o reportarse a sí mismo'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('No es miembro del servidor, o servidor suspendido'),
          '404': errorResponse('Servidor, miembro o mensaje inexistente (o de un canal que no ve)'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '409': errorResponse(
            'Ya existe un reporte pendiente del mismo miembro sobre ese contenido (code REPORT_ALREADY_PENDING)',
          ),
          '413': errorResponse('Cuerpo demasiado grande'),
          '415': errorResponse('Content-Type distinto de application/json'),
          '500': errorResponse('Error interno; se revierte la transacción'),
          '503': errorResponse('discordia-messaging no respondió al buscar el mensaje'),
        },
      },
    },
    '/servers/{serverId}/reports/{reportId}': {
      patch: {
        tags: ['Reportes'],
        operationId: 'resolveServerReport',
        summary: 'Resolver o descartar un reporte',
        description:
          'Requiere revisar reportes (mismo permiso que el listado). RESOLVED: se tomó una medida; DISMISSED: el reporte no corresponde. Solo cierra reportes PENDING: si otro moderador ya lo cerró responde 409 con code REPORT_ALREADY_CLOSED. Una vez cerrado, el mismo miembro puede volver a reportar ese contenido. Registra report.resolved para que el resto de los moderadores actualice su lista.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'reportId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/ResolveReport' },
              examples: { dismiss: { value: { status: 'DISMISSED' } } },
            },
          },
        },
        responses: {
          '200': {
            description: 'Reporte cerrado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Report' } } },
          },
          '400': errorResponse('UUID o cuerpo inválido'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('Sin permiso para revisar reportes, o servidor suspendido'),
          '404': errorResponse('Servidor o reporte inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PATCH'] } } },
          },
          '409': errorResponse('El reporte ya estaba cerrado (code REPORT_ALREADY_CLOSED)'),
          '413': errorResponse('Cuerpo demasiado grande'),
          '415': errorResponse('Content-Type distinto de application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/channels': {
      get: {
        tags: ['Canales'],
        operationId: 'listChannels',
        summary: 'Consultar los canales visibles y permisos efectivos del actor',
        description:
          'Disponible para el propietario y los miembros. Solo incluye canales con VIEW_CHANNEL efectivo para la identidad autenticada, nunca un userId elegido por query. Conserva los campos de Channel y agrega effectivePermissions (incluye SEND_MESSAGES solo si está concedido). Resuelve defaults, roles y overrides jerárquicos igual que check-membership. Owner y ADMINISTRATOR por rol tienen bypass. Excluye los hilos (type=THREAD), que se consultan por canal padre. Orden por categoryId (sin categoría primero), posición e ID; no renumera posiciones al filtrar. Cache-Control: private, no-store.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Array de canales visibles; vacío si no hay canales o ninguno es visible',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/VisibleChannel' } },
              },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('El usuario no pertenece al servidor'),
          '404': errorResponse('Servidor inexistente'),
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Canales'],
        operationId: 'createChannel',
        summary: 'Crear un canal de texto o voz',
        description:
          'Solo el dueño del servidor puede crear canales. El nombre debe ser único dentro del mismo servidor y categoría; la comparación distingue mayúsculas y minúsculas y quita espacios externos. Sin position se agrega al final; con position se desplazan los siguientes canales del mismo grupo. Los canales sin categoría forman su propio grupo. El cuerpo admite hasta 16 KiB.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            description: 'UUID de un servidor existente',
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateChannel' },
              examples: {
                text: {
                  summary: 'Texto al final, sin categoría',
                  value: { name: 'general', type: 'TEXT' },
                },
                voice: {
                  summary: 'Voz al principio, sin categoría',
                  value: { name: 'Reuniones', type: 'VOICE', position: 0 },
                },
                category: {
                  summary: 'Dentro de una categoría (reemplazar UUID)',
                  value: {
                    name: 'consultas',
                    type: 'TEXT',
                    categoryId: '33333333-3333-4333-8333-333333333333',
                  },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Canal creado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Channel' } } },
          },
          '400': errorResponse(
            'JSON, UUID o campos inválidos; posición posterior al final; categoría inexistente o de otro servidor',
          ),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('El usuario no es el dueño del servidor'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '409': errorResponse(
            'Nombre duplicado en el mismo servidor y categoría (distinguiendo mayúsculas), referencia modificada o posiciones agotadas',
          ),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/channels/{channelId}': {
      patch: {
        tags: ['Canales'],
        operationId: 'updateChannel',
        summary: 'Editar nombre, tema o categoría de un canal',
        description:
          'El owner o un miembro real con ADMINISTRATOR mediante un rol asignado puede editar y reordenar el canal. MANAGE_ROLES, defaults y overrides no conceden esta autoridad. Los campos omitidos se conservan. topic admite null o texto vacío para quitar el tema. Los nombres son únicos por servidor y categoría y distinguen mayúsculas.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'channelId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateChannel' },
              examples: {
                editDetails: {
                  summary: 'Editar nombre y tema',
                  value: { name: 'anuncios', topic: 'Novedades del servidor' },
                },
                moveCategory: {
                  summary: 'Mover a una categoría existente',
                  value: { categoryId: '33333333-3333-4333-8333-333333333333' },
                },
                removeCategory: {
                  summary: 'Quitar categoría (sección general)',
                  value: { categoryId: null },
                },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Canal actualizado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Channel' } } },
          },
          '400': errorResponse('UUID, JSON o campos inválidos'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere owner o ADMINISTRATOR por rol asignado'),
          '404': errorResponse('Servidor o canal inexistente en ese servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PATCH, DELETE'] } } },
          },
          '409': errorResponse('Nombre duplicado en la categoría'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
      delete: {
        tags: ['Canales'],
        operationId: 'deleteChannel',
        summary: 'Eliminar un canal con confirmación explícita',
        description:
          'Solo el propietario puede eliminar canales mientras no existan roles. Elimina el canal permanentemente y reordena su grupo. La eliminación del historial está pendiente de la integración con mensajes.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'channelId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                additionalProperties: false,
                required: ['confirm'],
                properties: { confirm: { type: 'boolean', enum: [true] } },
              },
            },
          },
        },
        responses: {
          '204': { description: 'Canal eliminado; sin cuerpo' },
          '400': errorResponse('Confirmación ausente o inválida; UUID o JSON inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el propietario puede eliminar canales'),
          '404': errorResponse('Servidor o canal inexistente en ese servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['PATCH, DELETE'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/channels/{channelId}/threads': {
      get: {
        tags: ['Canales'],
        operationId: 'listChannelThreads',
        summary: 'Listar los hilos de un canal de texto',
        description:
          'Requiere VIEW_CHANNEL efectivo sobre el canal padre; los permisos de los hilos se heredan de él. Solo admite canales TEXT. Devuelve los hilos ordenados por creación descendente. Los archivados se omiten salvo includeArchived=true. Los hilos no aparecen en GET /servers/{serverId}/channels.',
        security: [{ MockUserId: [] }],
        parameters: [
          ...['serverId', 'channelId'].map((name) => ({
            name,
            in: 'path' as const,
            required: true,
            schema: { type: 'string', format: 'uuid' },
          })),
          {
            name: 'includeArchived',
            in: 'query' as const,
            required: false,
            schema: { type: 'boolean', default: false },
            description: 'true incluye hilos archivados además de los activos.',
          },
        ],
        responses: {
          '200': {
            description: 'Hilos visibles del canal, con sus permisos efectivos',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Thread' } },
              },
            },
          },
          '400': errorResponse('UUID inválido o includeArchived distinto de true/false'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('El usuario no pertenece al servidor o no puede ver el canal'),
          '404': errorResponse('Servidor o canal inexistente, o el canal no es de texto'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      post: {
        tags: ['Canales'],
        operationId: 'createChannelThread',
        summary: 'Crear un hilo en un canal de texto',
        description:
          'Requiere VIEW_CHANNEL y SEND_MESSAGES efectivos sobre el canal padre. El creador queda como owner. sourceMessageId es opcional y permite vincular el hilo al mensaje del que nace, sea de quien sea (no hace falta ser su autor); messaging no se modifica porque los mensajes usan el UUID del hilo como canal. El nombre se recorta y admite entre 1 y 100 caracteres.',
        security: [{ MockUserId: [] }],
        parameters: ['serverId', 'channelId'].map((name) => ({
          name,
          in: 'path',
          required: true,
          schema: { type: 'string', format: 'uuid' },
        })),
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateThread' },
              examples: {
                fromMessage: {
                  summary: 'Hilo nacido de un mensaje',
                  value: {
                    name: 'Plan de lanzamiento',
                    sourceMessageId: '44444444-4444-4444-8444-444444444444',
                  },
                },
                plain: { value: { name: 'Dudas del canal' } },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Hilo creado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Thread' } } },
          },
          '400': errorResponse('JSON o UUID inválido; nombre vacío o mayor a 100 caracteres'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('El usuario no pertenece al servidor o no puede enviar mensajes'),
          '404': errorResponse('Servidor o canal inexistente, o el canal no es de texto'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, POST'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/threads/{threadId}': {
      parameters: ['serverId', 'threadId'].map((name) => ({
        name,
        in: 'path',
        required: true,
        schema: { type: 'string', format: 'uuid' },
      })),
      get: {
        tags: ['Canales'],
        operationId: 'getThread',
        summary: 'Consultar un hilo',
        description:
          'Requiere VIEW_CHANNEL efectivo heredado del canal padre. Devuelve el hilo con archived y effectivePermissions. Cache-Control: private, no-store.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Hilo visible',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Thread' } } },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('El usuario no pertenece al servidor o no puede ver el canal'),
          '404': errorResponse('Servidor o hilo inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PATCH, DELETE'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
      patch: {
        tags: ['Canales'],
        operationId: 'updateThread',
        summary: 'Renombrar, archivar o resolver un hilo',
        description:
          'Solo el owner del hilo (quien lo inició) puede renombrarlo, archivarlo o marcarlo como resuelto; el owner del servidor y ADMINISTRATOR reciben 403. Como en Stack Overflow, acceptedMessageId destaca el mensaje que respondió y deja el hilo resuelto (resolvedAt se conserva si ya lo estaba); resolved false lo reabre y quita la respuesta destacada; acceptedMessageId null solo quita el destacado. Resolver, destacar una respuesta nueva y reabrir agregan una entrada a resolutionEvents (RESOLVED, ANSWER_ACCEPTED con messageId, REOPENED); quitar el destacado no. messaging no se consulta: el mensaje no se valida y los clientes lo resaltan si lo encuentran en el hilo. Al archivar se registra archivedAt; desarchivar lo limpia. Un hilo archivado queda de solo lectura salvo para su owner o un administrador. Cambiar el nombre registra una entrada en renames. Crear y editar un hilo publica server.order.updated para que los clientes recarguen sus hilos. Los campos omitidos se conservan.',
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/UpdateThread' },
              examples: {
                rename: { value: { name: 'Plan de lanzamiento v2' } },
                archive: { value: { archived: true } },
                unarchive: { value: { archived: false } },
                resolve: { value: { resolved: true } },
                acceptAnswer: {
                  value: { acceptedMessageId: '44444444-4444-4444-8444-444444444444' },
                },
                reopen: { value: { resolved: false } },
              },
            },
          },
        },
        responses: {
          '200': {
            description: 'Hilo actualizado',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Thread' } } },
          },
          '400': errorResponse(
            'JSON inválido, sin campos, nombre fuera de rango o resolved false con acceptedMessageId',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere ser owner del hilo o ADMINISTRATOR'),
          '404': errorResponse('Servidor o hilo inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PATCH, DELETE'] } } },
          },
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
      delete: {
        tags: ['Canales'],
        operationId: 'deleteThread',
        summary: 'Eliminar un hilo',
        description:
          'El owner del hilo o un miembro con ADMINISTRATOR por rol asignado puede eliminarlo. Se emite channel.deleted para el hilo y su historial queda inaccesible por el borrado en cascada.',
        security: [{ MockUserId: [] }],
        responses: {
          '204': { description: 'Hilo eliminado; sin cuerpo' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Requiere ser owner del hilo o ADMINISTRATOR'),
          '404': errorResponse('Servidor o hilo inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET, PATCH, DELETE'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/invites': {
      post: {
        tags: ['Invitaciones'],
        operationId: 'createInvitation',
        summary: 'Crear una invitación',
        description:
          'Genera un código bearer criptográficamente seguro. Owner, miembro con ADMINISTRATOR por rol asignado o miembro con CREATE_INVITES desde roles/defaults válidos. Sin Membership no se heredan defaults; MANAGE_ROLES solo no autoriza. Se revalida dentro de la transacción de creación/outbox. Expiración y límite de usos opcionales. No consume la invitación ni crea membresías. No cambia la autorización de revocación.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateInvitation' },
              examples: {
                unlimited: { value: {} },
                limited: {
                  value: { expiresAt: '2026-10-01T12:00:00.000Z', maxUses: 10 },
                },
              },
            },
          },
        },
        responses: {
          '201': {
            description: 'Invitación creada',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Invitation' } },
            },
          },
          '400': errorResponse('UUID, fecha o límite de usos inválido'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('El usuario no puede generar invitaciones'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '409': errorResponse('El servidor cambió durante la operación'),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/invites/{invitationId}': {
      delete: {
        tags: ['Invitaciones'],
        operationId: 'revokeInvitation',
        summary: 'Revocar una invitación',
        description:
          'Asigna revokedAt de manera idempotente. Repetir la operación devuelve el mismo estado sin modificar el timestamp ni emitir otro evento de dominio.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'invitationId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Invitación revocada o estado revocado existente',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/Invitation' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('El usuario no puede revocar invitaciones'),
          '404': errorResponse('Servidor o invitación inexistente para ese servidor'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['DELETE'] } } },
          },
          '409': errorResponse('El servidor cambió durante la operación'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/ownership-transfers/me': {
      get: {
        tags: ['Servidores'],
        operationId: 'listCurrentUserPendingOwnershipTransfers',
        summary: 'Consultar transferencias de ownership pendientes del usuario actual',
        description:
          'Devuelve las solicitudes de transferencia con estado PENDING donde el usuario autenticado sea el emisor (owner actual) o el destinatario. Incluye nombre e icono del servidor.',
        security: [{ MockUserId: [] }],
        responses: {
          '200': {
            description: 'Listado de transferencias pendientes del usuario actual',
            content: {
              'application/json': {
                schema: { $ref: '#/components/schemas/UserOwnershipTransfers' },
              },
            },
          },
          '401': errorResponse('X-User-Id ausente o inválido'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/ownership-transfers': {
      post: {
        tags: ['Servidores'],
        operationId: 'createOwnershipTransfer',
        summary: 'Solicitar la transferencia de propiedad del servidor',
        description:
          'Solo el propietario actual puede iniciar una transferencia hacia un miembro del servidor. La solicitud se crea con estado PENDING y no modifica el ownership ni las membresías. El destinatario debe aceptar expresamente para convertirse en el nuevo propietario. Solo puede existir una transferencia pendiente por servidor y no existe expiración automática. Repetir la solicitud al mismo destinatario devuelve 200 con la solicitud existente. Iniciar una solicitud hacia otro destinatario mientras existe una pendiente devuelve 409 Conflict. La creación de la solicitud no genera el evento ownership.transferred: registra ownership.transfer.requested en la outbox, solo cuando la crea (201); el 200 idempotente no lo repite.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateOwnershipTransfer' },
            },
          },
        },
        responses: {
          '201': {
            description: 'Solicitud de transferencia de ownership creada',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/OwnershipTransfer' } },
            },
          },
          '200': {
            description: 'Solicitud de transferencia pendiente idéntica ya existente',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/OwnershipTransfer' } },
            },
          },
          '400': errorResponse(
            'UUID o cuerpo inválidos, o intento de transferencia de propiedad hacia uno mismo',
          ),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el propietario actual puede solicitar la transferencia'),
          '404': errorResponse('Servidor inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '409': errorResponse(
            'El destinatario no es miembro del servidor o ya existe una transferencia pendiente hacia otra persona',
          ),
          '413': errorResponse('Cuerpo mayor a 16 KiB'),
          '415': errorResponse('Content-Type debe ser application/json'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/ownership-transfers/{transferId}/accept': {
      post: {
        tags: ['Servidores'],
        operationId: 'acceptOwnershipTransfer',
        summary: 'Aceptar una transferencia de propiedad',
        description:
          'Solo el destinatario de la transferencia puede aceptarla. Transfiere Server.ownerId al destinatario, marca la transferencia como ACCEPTED y emite el evento ownership.transferred en la outbox dentro de una única transacción. El owner anterior conserva su Membership como miembro regular. Es idempotente ante reintentos del mismo destinatario.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'transferId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Transferencia aceptada exitosamente o estado aceptado existente',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/OwnershipTransfer' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el destinatario de la transferencia puede aceptarla'),
          '404': errorResponse('Servidor o transferencia de ownership inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '409': errorResponse(
            'La transferencia ya no está pendiente, el owner cambió previamente o el destinatario dejó de ser miembro',
          ),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/ownership-transfers/{transferId}/reject': {
      post: {
        tags: ['Servidores'],
        operationId: 'rejectOwnershipTransfer',
        summary: 'Rechazar una transferencia de propiedad',
        description:
          'Solo el destinatario de la transferencia puede rechazarla. Marca la transferencia como REJECTED sin modificar el ownerId del servidor y registra ownership.transfer.rejected en la outbox en la misma transacción. Es idempotente ante reintentos (un reintento no genera otro evento).',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'transferId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Transferencia rechazada exitosamente o estado rechazado existente',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/OwnershipTransfer' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el destinatario de la transferencia puede rechazarla'),
          '404': errorResponse('Servidor o transferencia de ownership inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '409': errorResponse('La transferencia ya fue aceptada o cancelada'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/servers/{serverId}/ownership-transfers/{transferId}/cancel': {
      post: {
        tags: ['Servidores'],
        operationId: 'cancelOwnershipTransfer',
        summary: 'Cancelar una transferencia de propiedad',
        description:
          'Solo el owner actual que inició la transferencia puede cancelarla. Marca la transferencia como CANCELLED, liberando el slot de transferencia pendiente del servidor para poder iniciar otra, y registra ownership.transfer.cancelled (reason OWNER) en la outbox en la misma transacción. Es idempotente ante reintentos autorizados (un reintento no genera otro evento).',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'serverId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
          {
            name: 'transferId',
            in: 'path',
            required: true,
            schema: { type: 'string', format: 'uuid' },
          },
        ],
        responses: {
          '200': {
            description: 'Transferencia cancelada exitosamente o estado cancelado existente',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/OwnershipTransfer' } },
            },
          },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el owner del servidor que la inició puede cancelarla'),
          '404': errorResponse('Servidor o transferencia de ownership inexistente'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '409': errorResponse('La transferencia ya fue aceptada o rechazada'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/invites/{code}/join': {
      post: {
        tags: ['Invitaciones'],
        operationId: 'joinServerByInvitation',
        summary: 'Unirse a un servidor mediante una invitación',
        description:
          'Bloquea únicamente la invitación consumida, valida su disponibilidad y crea atómicamente la Membership, el incremento de uses y membership.added. Repetir el join de un miembro existente devuelve alreadyMember=true sin consumir otro uso, incluso si luego la invitación expiró, fue revocada o se agotó. Los bans prevalecen: un usuario con ServerBan recibe 403 con cualquier invitación, sin crear Membership ni consumir uses. El ban se consulta dentro de la misma transacción serializable del join, por lo que un ban concurrente nunca deja al usuario adentro.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'code',
            in: 'path',
            required: true,
            description: 'Código bearer base64url de 32 caracteres.',
            schema: {
              type: 'string',
              minLength: 32,
              maxLength: 32,
              pattern: '^[A-Za-z0-9_-]{32}$',
            },
          },
        ],
        responses: {
          '200': {
            description: 'Ingreso realizado o Membership ya existente',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/JoinInvitation' } },
            },
          },
          '401': errorResponse('X-User-Id ausente o inválido'),
          '403': errorResponse('El usuario está baneado del servidor'),
          '404': errorResponse('Invitación inválida o no disponible'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
          },
          '409': errorResponse('Un recurso relacionado cambió durante la operación'),
          '500': errorResponse('Error interno'),
        },
      },
    },
    '/invites/{code}': {
      get: {
        tags: ['Invitaciones'],
        operationId: 'previewInvitation',
        summary: 'Consultar una invitación sin consumirla',
        description:
          'Requiere identidad y devuelve solamente datos públicos mínimos del servidor. No incrementa uses, no crea Membership, no escribe outbox y no modifica la invitación. El POST de join vuelve a validar en una transacción Serializable con reintentos ante conflictos y es la autoridad final: una preview válida puede dejar de estar disponible antes del join.',
        security: [{ MockUserId: [] }],
        parameters: [
          {
            name: 'code',
            in: 'path',
            required: true,
            description: 'Código bearer base64url de 32 caracteres.',
            schema: {
              type: 'string',
              minLength: 32,
              maxLength: 32,
              pattern: '^[A-Za-z0-9_-]{32}$',
            },
          },
        ],
        responses: {
          '200': {
            description: 'Preview mínima de una invitación disponible',
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/InvitationPreview' } },
            },
          },
          '401': errorResponse('X-User-Id ausente o inválido'),
          '404': errorResponse('Invitación inválida o no disponible'),
          '405': {
            ...errorResponse('Método no permitido'),
            headers: { Allow: { schema: { type: 'string', enum: ['GET'] } } },
          },
          '500': errorResponse('Error interno'),
        },
      },
    },
  },
  components: {
    securitySchemes: {
      AccessBearer: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Access token de discordia-users. Servers verifica firma, vencimiento, revocación y permisos actuales del servidor; ignora X-User-Id y X-User-Role.',
      },
      MockUserId: {
        type: 'apiKey',
        in: 'header',
        name: 'X-User-Id',
        description: 'Ingresar el UUID del owner del servidor. Identidad mock temporal.',
      },
      StaffBearer: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Access token de discordia-users con rol staff.',
      },
    },
    schemas: {
      BoostBenefits: {
        type: 'object',
        additionalProperties: false,
        required: ['emojiCapacity', 'customBanner'],
        properties: {
          emojiCapacity: { type: 'integer', example: 100 },
          customBanner: { type: 'boolean' },
        },
      },
      BoostLevel: {
        type: 'object',
        additionalProperties: false,
        required: ['level', 'requiredBoosts', 'benefits'],
        properties: {
          level: { type: 'integer', enum: [1, 2, 3] },
          requiredBoosts: { type: 'integer', enum: [5, 15, 30] },
          benefits: { $ref: '#/components/schemas/BoostBenefits' },
        },
      },
      ServerBoosts: {
        type: 'object',
        additionalProperties: false,
        required: [
          'serverId',
          'boostCount',
          'level',
          'benefits',
          'nextLevel',
          'levels',
          'myBoosts',
        ],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          boostCount: { type: 'integer', minimum: 0 },
          level: { type: 'integer', enum: [0, 1, 2, 3] },
          benefits: { $ref: '#/components/schemas/BoostBenefits' },
          nextLevel: {
            nullable: true,
            allOf: [{ $ref: '#/components/schemas/BoostLevel' }],
            description: 'null en el nivel máximo; incluye missingBoosts',
          },
          levels: { type: 'array', items: { $ref: '#/components/schemas/BoostLevel' } },
          myBoosts: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'pricePoints', 'boostedAt'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                pricePoints: { type: 'integer' },
                boostedAt: { type: 'string', format: 'date-time' },
              },
            },
          },
        },
      },
      ServerBoostMutation: {
        allOf: [
          { $ref: '#/components/schemas/ServerBoosts' },
          {
            type: 'object',
            required: ['boostId', 'levelChanged'],
            properties: {
              boostId: { type: 'string', format: 'uuid' },
              levelChanged: { type: 'boolean' },
            },
          },
        ],
      },
      BatchChannelPermissionsInput: {
        type: 'object',
        additionalProperties: false,
        required: ['expectedVersion', 'changes'],
        properties: {
          expectedVersion: { type: 'integer', minimum: 0, maximum: MAX_PERMISSIONS_VERSION },
          changes: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_CHANNEL_PERMISSION_CHANGES,
            description:
              'roleIds únicos; todos deben pertenecer al servidor. Reemplazos completos o reset, nunca ambos.',
            items: {
              oneOf: [
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['roleId', 'allow', 'deny'],
                  properties: {
                    roleId: { type: 'string', format: 'uuid' },
                    allow: {
                      type: 'array',
                      items: { type: 'string', enum: configurableChannelPermissions },
                    },
                    deny: {
                      type: 'array',
                      items: { type: 'string', enum: configurableChannelPermissions },
                    },
                  },
                },
                {
                  type: 'object',
                  additionalProperties: false,
                  required: ['roleId', 'reset'],
                  properties: {
                    roleId: { type: 'string', format: 'uuid' },
                    reset: { type: 'boolean', enum: [true] },
                  },
                },
              ],
            },
          },
        },
      },
      ChannelRolePermissionsInput: {
        type: 'object',
        additionalProperties: false,
        required: ['allow', 'deny'],
        description:
          'TEXT: VIEW_CHANNEL/SEND_MESSAGES/MENTION_ROLES/MENTION_EVERYONE/PIN_MESSAGES/MANAGE_MESSAGES. VOICE: VIEW_CHANNEL/CONNECT_VOICE/SEND_MESSAGES/MENTION_ROLES/MENTION_EVERYONE. ADMINISTRATOR prohibido. Sin intersección; duplicados normalizados. Incompatibles: 400 sin conversión histórica.',
        properties: {
          allow: { type: 'array', items: { type: 'string', enum: configurableChannelPermissions } },
          deny: { type: 'array', items: { type: 'string', enum: configurableChannelPermissions } },
        },
      },
      ChannelRolePermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['channelId', 'roleId', 'allow', 'deny'],
        properties: {
          channelId: { type: 'string', format: 'uuid' },
          roleId: { type: 'string', format: 'uuid' },
          allow: { type: 'array', items: { type: 'string', enum: configurableChannelPermissions } },
          deny: { type: 'array', items: { type: 'string', enum: configurableChannelPermissions } },
        },
      },
      ChannelPermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['channelId', 'channelType', 'version', 'availablePermissions', 'data'],
        properties: {
          channelId: { type: 'string', format: 'uuid' },
          channelType: { type: 'string', enum: ['TEXT', 'VOICE'] },
          version: {
            type: 'integer',
            minimum: 0,
            maximum: MAX_PERMISSIONS_VERSION,
            description: 'Versión de overrides persistidos, no de roles, jerarquía ni defaults.',
          },
          availablePermissions: {
            type: 'array',
            items: { type: 'string', enum: configurableChannelPermissions },
          },
          data: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['channelId', 'roleId', 'name', 'position', 'configured', 'allow', 'deny'],
              properties: {
                channelId: { type: 'string', format: 'uuid' },
                roleId: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                position: { type: 'integer' },
                configured: { type: 'boolean' },
                allow: {
                  type: 'array',
                  items: { type: 'string', enum: configurableChannelPermissions },
                },
                deny: {
                  type: 'array',
                  items: { type: 'string', enum: configurableChannelPermissions },
                },
              },
            },
          },
        },
      },
      UpdateDefaultPermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['permissions'],
        properties: {
          permissions: {
            type: 'array',
            items: { type: 'string', enum: [...VALID_DEFAULT_PERMISSIONS] },
            description:
              'Reemplazo completo; vacío válido, duplicados normalizados. ADMINISTRATOR y MANAGE_ROLES no son defaults; CREATE_INVITES sí.',
          },
        },
      },
      UpdateRolePermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['permissions'],
        properties: {
          permissions: {
            type: 'array',
            items: { type: 'string', enum: [...VALID_PERMISSIONS] },
            description:
              'Reemplazo completo. Vacío permitido; duplicados se normalizan y el resultado se ordena.',
          },
        },
      },
      ServerEmoji: {
        type: 'object',
        required: ['id', 'serverId', 'name', 'url', 'animated', 'createdBy', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string', pattern: '^[A-Za-z0-9_]{2,32}$' },
          url: { type: 'string', format: 'uri' },
          animated: { type: 'boolean' },
          createdBy: { type: 'string', format: 'uuid' },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      ServerEmojiList: {
        type: 'object',
        required: ['serverId', 'emojis', 'capacity', 'canManage'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          emojis: { type: 'array', items: { $ref: '#/components/schemas/ServerEmoji' } },
          capacity: { type: 'integer', example: 50 },
          canManage: { type: 'boolean' },
        },
      },
      CreateServerEmoji: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'objectKey'],
        properties: {
          name: { type: 'string', pattern: '^[A-Za-z0-9_]{2,32}$', example: 'party_blob' },
          objectKey: { type: 'string', example: 'emoji/0b0f7c4e-8e57-4b3c-9d8e-2a3c1d9f0a11.png' },
        },
      },
      ResolvedEmoji: {
        type: 'object',
        required: ['id', 'serverId', 'name', 'url', 'animated', 'available'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          url: { type: 'string', format: 'uri' },
          animated: { type: 'boolean' },
          available: { type: 'boolean', description: 'false si el emoji fue eliminado' },
        },
      },
      UpdateWordFilter: {
        type: 'object',
        additionalProperties: false,
        required: ['words'],
        properties: {
          words: {
            type: 'array',
            maxItems: MAX_BLOCKED_WORDS,
            items: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_BLOCKED_WORD_LENGTH,
              description: 'Una sola palabra, solo letras o números (con tildes).',
            },
          },
        },
        example: { words: ['spoiler', 'troll'] },
      },
      WordFilter: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'words', 'canManage'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          words: { type: 'array', items: { type: 'string' } },
          canManage: {
            type: 'boolean',
            enum: [true],
            description: 'Siempre true: solo quien modera recibe 200.',
          },
        },
      },
      DefaultPermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'permissions', 'canManage', 'actorPermissions'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          permissions: {
            type: 'array',
            items: { type: 'string', enum: [...VALID_DEFAULT_PERMISSIONS] },
            description:
              'Permisos que todo miembro del servidor tiene sin rol. Inicialmente ["VIEW_CHANNEL", "SEND_MESSAGES", "CONNECT_VOICE", "MENTION_ROLES"].',
          },
          canManage: {
            type: 'boolean',
            description:
              'true si el actor puede editar los defaults (owner o ADMINISTRATOR en sus permisos base).',
          },
          actorPermissions: {
            type: 'array',
            items: { type: 'string', enum: [...VALID_PERMISSIONS] },
            description:
              'Permisos efectivos del actor: defaults más los de sus roles (todo el catálogo para owner/ADMINISTRATOR). La UI ofrece @everyone en el autocompletado si incluye MENTION_EVERYONE.',
          },
        },
      },
      MemberRoleUnavailableReason: {
        type: 'string',
        nullable: true,
        enum: [
          'MISSING_MANAGE_ROLES_PERMISSION',
          'TARGET_PROTECTED',
          'INSUFFICIENT_ROLE_HIERARCHY',
          'ROLE_PERMISSIONS_OUT_OF_SCOPE',
          'ROLE_ALREADY_ASSIGNED',
          'ROLE_NOT_ASSIGNED',
          null,
        ],
      },
      MemberRolesContext: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'membershipId', 'roles'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          membershipId: { type: 'string', format: 'uuid' },
          roles: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: [
                'roleId',
                'name',
                'position',
                'assigned',
                'canAssign',
                'canRemove',
                'assignUnavailableReason',
                'removeUnavailableReason',
              ],
              properties: {
                roleId: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                position: { type: 'integer', minimum: 0 },
                assigned: { type: 'boolean' },
                canAssign: { type: 'boolean' },
                canRemove: { type: 'boolean' },
                assignUnavailableReason: {
                  $ref: '#/components/schemas/MemberRoleUnavailableReason',
                },
                removeUnavailableReason: {
                  $ref: '#/components/schemas/MemberRoleUnavailableReason',
                },
              },
            },
          },
        },
      },
      SetDefaultRole: {
        type: 'object',
        additionalProperties: false,
        required: ['roleId'],
        properties: { roleId: { type: 'string', format: 'uuid', nullable: true } },
      },
      DefaultRole: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'defaultRoleId'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          defaultRoleId: { type: 'string', format: 'uuid', nullable: true },
        },
      },
      RoleManagementContext: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'defaultRoleId', 'actor', 'roles'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          defaultRoleId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description:
              'Rol asignado automáticamente a futuros ingresos; null si no está configurado. Distinto de defaultPermissions.',
          },
          actor: {
            type: 'object',
            additionalProperties: false,
            required: [
              'isOwner',
              'hasAdministratorRole',
              'hasManageRolesPermission',
              'highestRolePosition',
              'canCreateRoles',
              'grantablePermissions',
              'reorderablePositions',
            ],
            properties: {
              isOwner: { type: 'boolean' },
              hasAdministratorRole: {
                type: 'boolean',
                description:
                  'ADMINISTRATOR explícito en un rol realmente asignado, nunca defaults/overrides.',
              },
              hasManageRolesPermission: {
                type: 'boolean',
                description:
                  'MANAGE_ROLES explícito en un rol asignado. Owner/ADMINISTRATOR pueden gestionar sin tener este flag.',
              },
              highestRolePosition: {
                type: 'integer',
                nullable: true,
                minimum: 0,
                description:
                  'Máximo de todos los roles asignados. Null si no tiene roles, incluso owner.',
              },
              canCreateRoles: {
                type: 'boolean',
                description:
                  'Autoridad de creación y espacio disponible en posiciones. Owner crea arriba, otros debajo de su máximo.',
              },
              grantablePermissions: {
                type: 'array',
                uniqueItems: true,
                items: { type: 'string', enum: [...VALID_PERMISSIONS] },
                description:
                  'Permisos concedibles al editar un rol elegible; no autoridad global. Owner/ADMINISTRATOR: catálogo completo; gestor: base válida de roles/defaults; miembro común: [].',
              },
              reorderablePositions: {
                type: 'array',
                uniqueItems: true,
                items: { type: 'integer', minimum: 0 },
                description:
                  'Slots elegibles DESC, no necesariamente consecutivos. [] si hay menos de dos roles movibles. No es autorización de cualquier arrastre.',
              },
            },
          },
          roles: {
            type: 'array',
            items: { $ref: '#/components/schemas/RoleWithManagementCapabilities' },
          },
        },
      },
      RoleWithManagementCapabilities: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'serverId',
          'name',
          'position',
          'permissions',
          'createdAt',
          'updatedAt',
          'assignedToActor',
          'capabilities',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          position: { type: 'integer', minimum: 0 },
          permissions: { type: 'array', items: { type: 'string', enum: [...VALID_PERMISSIONS] } },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
          assignedToActor: { type: 'boolean' },
          capabilities: {
            type: 'object',
            additionalProperties: false,
            required: [
              'canEditPermissions',
              'selectablePermissions',
              'requiredPermissions',
              'canAssignToEligibleMembers',
              'canRemoveFromEligibleMembers',
              'canReorder',
            ],
            properties: {
              canEditPermissions: {
                type: 'boolean',
                description:
                  'Permite abrir edición de este rol. El nuevo conjunto también debe ser seleccionable y conservar requiredPermissions.',
              },
              selectablePermissions: {
                type: 'array',
                uniqueItems: true,
                items: { type: 'string', enum: [...VALID_PERMISSIONS] },
              },
              requiredPermissions: {
                type: 'array',
                uniqueItems: true,
                items: { type: 'string', enum: ['ADMINISTRATOR', 'MANAGE_ROLES'] },
                description:
                  'Permisos propios que deben permanecer al editar. No es una restricción global sobre asignaciones o reordenamiento.',
              },
              canAssignToEligibleMembers: {
                type: 'boolean',
                description: 'Elegibilidad del rol, NO autorización sobre cualquier destinatario.',
              },
              canRemoveFromEligibleMembers: {
                type: 'boolean',
                description:
                  'Elegibilidad del rol para quitar asignaciones a destinatarios autorizados.',
              },
              canReorder: {
                type: 'boolean',
                description:
                  'Puede permutarse con otros roles elegibles en reorderablePositions; roles protegidos no cambian posición.',
              },
            },
          },
        },
      },
      ReorderRoles: {
        type: 'object',
        additionalProperties: false,
        required: ['roleIds'],
        properties: {
          roleIds: {
            type: 'array',
            uniqueItems: true,
            items: { type: 'string', format: 'uuid' },
            description:
              'Conjunto completo, de mayor a menor jerarquía. Vacío solo si no existen roles.',
          },
        },
      },
      RoleOrder: {
        type: 'object',
        required: ['data'],
        properties: { data: { type: 'array', items: { $ref: '#/components/schemas/Role' } } },
      },
      CreateRole: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: {
            type: 'string',
            minLength: 1,
            maxLength: 100,
            description: 'Se aplica trim antes de validar y persistir.',
          },
        },
      },
      Role: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'serverId', 'name', 'position', 'permissions', 'createdAt', 'updatedAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          position: {
            type: 'integer',
            minimum: 0,
            maximum: 2147483647,
            description:
              'Mayor posición significa mayor jerarquía. Las operaciones mantienen 0..N-1 por servidor.',
          },
          permissions: {
            type: 'array',
            items: { type: 'string', enum: [...VALID_PERMISSIONS] },
            description: 'Permisos del catálogo. Inicialmente vacíos; editables mediante SCRUM-26.',
          },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      CreateCategory: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: { name: { type: 'string', minLength: 1, maxLength: 100 } },
      },
      Category: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'serverId', 'name', 'position', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          position: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      CreateServer: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: {
            type: 'string',
            minLength: 1,
            maxLength: SERVER_NAME_MAX_LENGTH,
            description:
              'Se quitan los espacios externos. El máximo es una decisión del equipo para US 6.',
          },
          iconUrl: {
            type: 'string',
            minLength: 1,
            nullable: true,
            description:
              'URL de una imagen subida a discordia-media con el purpose server_icon (MEDIA_PUBLIC_BASE_URL/server_icon/<uuid>.<jpeg|png|webp>) o null. Media solo firma ese purpose para JPEG, PNG o WebP de hasta 5 MB, así que la key garantiza el tipo y el tamaño; una URL de otro purpose (attachment, avatar, emoji, server_banner) da 400.',
          },
          template: {
            type: 'string',
            enum: [...SERVER_TEMPLATE_IDS],
            default: 'custom',
            description:
              'Estructura inicial de categorías y canales. custom = general + general-voice sin categoría.',
          },
        },
      },
      ServerTemplateChannel: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'type'],
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: ['TEXT', 'VOICE'] },
        },
      },
      ServerTemplate: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'emoji', 'description', 'uncategorized', 'categories'],
        properties: {
          id: { type: 'string', enum: [...SERVER_TEMPLATE_IDS] },
          title: { type: 'string' },
          emoji: { type: 'string' },
          description: { type: 'string' },
          uncategorized: {
            type: 'array',
            description: 'Canales sin categoría, en orden (posición 0..n).',
            items: { $ref: '#/components/schemas/ServerTemplateChannel' },
          },
          categories: {
            type: 'array',
            description: 'Categorías en orden, cada una con sus canales en orden.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name', 'channels'],
              properties: {
                name: { type: 'string' },
                channels: {
                  type: 'array',
                  items: { $ref: '#/components/schemas/ServerTemplateChannel' },
                },
              },
            },
          },
        },
      },
      ServerTemplateList: {
        type: 'object',
        additionalProperties: false,
        required: ['data'],
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/ServerTemplate' } },
        },
      },
      UpdateServerRequest: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          name: {
            type: 'string',
            minLength: 1,
            maxLength: SERVER_NAME_MAX_LENGTH,
            description: 'Mismas reglas que al crear; se quitan los espacios externos.',
          },
          iconUrl: {
            type: 'string',
            minLength: 1,
            nullable: true,
            description:
              'URL de una imagen subida a discordia-media con el purpose server_icon (MEDIA_PUBLIC_BASE_URL/server_icon/<uuid>.<jpeg|png|webp>); null quita el ícono. Media solo firma ese purpose para JPEG, PNG o WebP de hasta 5 MB: una URL de otro purpose (attachment, avatar, emoji, server_banner) da 400 y no se guarda nada.',
          },
          bannerUrl: {
            type: 'string',
            minLength: 1,
            nullable: true,
            description:
              'URL de una imagen subida a discordia-media con el purpose server_banner (MEDIA_PUBLIC_BASE_URL/server_banner/<uuid>.<jpeg|png|webp>); null quita el banner. Media solo firma ese purpose para JPEG, PNG o WebP de hasta 5 MB: una URL de otro purpose (attachment, avatar, emoji, server_icon) da 400 y no se guarda nada. Requiere el nivel 2 de boost (15 boosts activos); sin él, poner un banner nuevo responde 403 CUSTOM_BANNER_LOCKED (único punto de chequeo: canUseServerBanner). Quitarlo (null) siempre se permite.',
          },
        },
      },
      Server: {
        type: 'object',
        required: ['id', 'name', 'iconUrl', 'bannerUrl', 'ownerId', 'createdAt', 'updatedAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          iconUrl: { type: 'string', nullable: true },
          bannerUrl: { type: 'string', nullable: true },
          ownerId: { type: 'string', format: 'uuid' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      ServerListItem: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'iconUrl', 'bannerUrl', 'ownerId', 'status'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          iconUrl: { type: 'string', nullable: true },
          bannerUrl: { type: 'string', nullable: true },
          ownerId: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['active', 'suspended'],
            description: 'Un servidor suspendido se sigue listando; sus endpoints responden 403.',
          },
        },
      },
      ServerList: {
        type: 'object',
        additionalProperties: false,
        required: ['data'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/ServerListItem' },
          },
        },
      },
      CommonServer: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'iconUrl'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          iconUrl: { type: 'string', nullable: true },
        },
      },
      CommonServersResponse: {
        type: 'object',
        additionalProperties: false,
        required: ['data'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/CommonServer' },
          },
        },
      },
      UpdateCategory: {
        type: 'object',
        additionalProperties: false,
        required: ['position'],
        properties: {
          position: {
            type: 'integer',
            minimum: 0,
            maximum: 2147483647,
            description: 'Posicion final, desde cero hasta la ultima categoria existente.',
          },
        },
      },
      UpdateChannel: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          topic: { type: 'string', nullable: true, maxLength: 1024 },
          position: {
            type: 'integer',
            minimum: 0,
            maximum: 2147483647,
            description:
              'Posicion final dentro del grupo destino. Desplaza los canales intermedios. Al cambiar categoria, omitirla agrega al final.',
          },
          categoryId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description:
              'Categoría destino del mismo servidor; null quita la categoría. Agrega al final del destino y cierra el hueco de origen. Repetir la categoría conserva la posición. Si el nombre final ya existe en destino devuelve 409 sin cambios.',
          },
        },
      },
      CreateChannel: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'type'],
        properties: {
          name: {
            type: 'string',
            minLength: 1,
            maxLength: 100,
            description:
              'Se quitan los espacios externos. Debe ser único dentro del servidor y categoría; distingue mayúsculas y minúsculas.',
          },
          type: { type: 'string', enum: ['TEXT', 'VOICE'] },
          categoryId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description:
              'Opcional. Debe pertenecer al mismo servidor. Null significa sin categoría.',
          },
          position: {
            type: 'integer',
            minimum: 0,
            maximum: 2147483647,
            description:
              'Opcional, desde 0 hasta el final del grupo. Si se omite, agrega al final.',
          },
        },
      },
      Channel: {
        type: 'object',
        required: [
          'id',
          'serverId',
          'name',
          'type',
          'topic',
          'categoryId',
          'position',
          'createdAt',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          type: { type: 'string', enum: ['TEXT', 'VOICE'] },
          topic: { type: 'string', nullable: true, maxLength: 1024 },
          categoryId: { type: 'string', format: 'uuid', nullable: true },
          position: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      VisibleChannel: {
        allOf: [
          { $ref: '#/components/schemas/Channel' },
          {
            type: 'object',
            required: ['effectivePermissions'],
            properties: {
              effectivePermissions: {
                type: 'array',
                uniqueItems: true,
                items: { type: 'string', enum: VALID_PERMISSIONS },
                description:
                  'Permisos efectivos del actor en este canal, con los mismos bypasses y resolución jerárquica que check-membership. VIEW_CHANNEL siempre está presente en esta lista pública. SEND_MESSAGES no es necesario para visualizar el canal.',
              },
            },
          },
        ],
      },
      CreateThread: {
        type: 'object',
        additionalProperties: false,
        required: ['name'],
        properties: {
          name: {
            type: 'string',
            minLength: 1,
            maxLength: 100,
            description: 'Se recortan los espacios externos.',
          },
          sourceMessageId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description:
              'Opcional. Mensaje del canal padre desde el que se crea el hilo; no se valida contra messaging.',
          },
        },
      },
      UpdateThread: {
        type: 'object',
        additionalProperties: false,
        minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          archived: {
            type: 'boolean',
            description:
              'true registra archivedAt y deja el hilo de solo lectura; false lo reactiva y limpia archivedAt.',
          },
          resolved: {
            type: 'boolean',
            description:
              'true marca el hilo como resuelto; false lo reabre y quita acceptedMessageId.',
          },
          acceptedMessageId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description:
              'Mensaje del hilo destacado como respuesta; un UUID deja el hilo resuelto y null quita el destacado.',
          },
        },
      },
      Thread: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'serverId',
          'name',
          'type',
          'topic',
          'categoryId',
          'position',
          'createdAt',
          'parentChannelId',
          'ownerId',
          'archived',
          'archivedAt',
          'sourceMessageId',
          'resolved',
          'resolvedAt',
          'acceptedMessageId',
          'effectivePermissions',
          'renames',
          'resolutionEvents',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          type: { type: 'string', enum: ['THREAD'] },
          topic: { type: 'string', nullable: true, maxLength: 1024 },
          categoryId: { type: 'string', format: 'uuid', nullable: true },
          position: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', format: 'date-time' },
          parentChannelId: {
            type: 'string',
            format: 'uuid',
            description: 'Canal TEXT del que se heredan los permisos.',
          },
          ownerId: { type: 'string', format: 'uuid' },
          archived: { type: 'boolean' },
          archivedAt: { type: 'string', format: 'date-time', nullable: true },
          sourceMessageId: { type: 'string', format: 'uuid', nullable: true },
          resolved: { type: 'boolean' },
          resolvedAt: { type: 'string', format: 'date-time', nullable: true },
          acceptedMessageId: {
            type: 'string',
            format: 'uuid',
            nullable: true,
            description: 'Mensaje del hilo destacado como respuesta.',
          },
          renames: {
            type: 'array',
            description:
              'Cambios de nombre en orden cronológico. Los clientes los muestran como avisos del sistema dentro del hilo.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'actorId', 'name', 'createdAt'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                actorId: { type: 'string', format: 'uuid' },
                name: { type: 'string' },
                createdAt: { type: 'string', format: 'date-time' },
              },
            },
          },
          resolutionEvents: {
            type: 'array',
            description:
              'Resoluciones en orden cronológico. Los clientes las muestran como avisos del sistema dentro del hilo.',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'actorId', 'kind', 'messageId', 'createdAt'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                actorId: { type: 'string', format: 'uuid' },
                kind: { type: 'string', enum: ['RESOLVED', 'ANSWER_ACCEPTED', 'REOPENED'] },
                messageId: {
                  type: 'string',
                  format: 'uuid',
                  nullable: true,
                  description: 'Mensaje destacado; solo en ANSWER_ACCEPTED.',
                },
                createdAt: { type: 'string', format: 'date-time' },
              },
            },
          },
          effectivePermissions: {
            type: 'array',
            uniqueItems: true,
            items: { type: 'string', enum: VALID_PERMISSIONS },
            description:
              'Permisos efectivos heredados del canal padre. En hilos archivados SEND_MESSAGES solo aparece para el owner o un administrador.',
          },
        },
      },
      CreateInvitation: {
        type: 'object',
        additionalProperties: false,
        properties: {
          expiresAt: {
            type: 'string',
            format: 'date-time',
            nullable: true,
            description: 'Opcional. Debe ser estrictamente posterior al momento de creación.',
          },
          maxUses: {
            type: 'integer',
            minimum: 1,
            maximum: 2147483647,
            nullable: true,
            description: 'Opcional. Null significa sin límite de usos.',
          },
        },
      },
      Invitation: {
        type: 'object',
        required: [
          'id',
          'serverId',
          'code',
          'createdBy',
          'expiresAt',
          'maxUses',
          'uses',
          'revokedAt',
          'createdAt',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          code: {
            type: 'string',
            minLength: 32,
            maxLength: 32,
            description: 'Secreto bearer URL-safe. No se publica en eventos.',
          },
          createdBy: { type: 'string', format: 'uuid' },
          expiresAt: { type: 'string', format: 'date-time', nullable: true },
          maxUses: { type: 'integer', minimum: 1, nullable: true },
          uses: { type: 'integer', minimum: 0 },
          revokedAt: { type: 'string', format: 'date-time', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      InvitationPreview: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'serverName', 'serverIconUrl'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          serverName: { type: 'string' },
          serverIconUrl: { type: 'string', nullable: true },
        },
      },
      JoinInvitation: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'alreadyMember'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          alreadyMember: {
            type: 'boolean',
            description:
              'True cuando la Membership ya existía y no se consumió otro uso ni se emitió otro evento.',
          },
        },
      },
      LeaveServerResponse: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'leftNow'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          leftNow: {
            type: 'boolean',
            description:
              'True solo si esta operación eliminó la Membership y generó membership.revoked.',
          },
        },
      },
      Member: {
        type: 'object',
        additionalProperties: false,
        required: ['membershipId', 'userId', 'joinedAt'],
        properties: {
          membershipId: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          joinedAt: { type: 'string', format: 'date-time' },
          timedOutUntil: {
            type: 'string',
            format: 'date-time',
            nullable: true,
            description:
              'Solo en GET /servers/{serverId}/members: fin del aislamiento temporal vigente, o null si no está aislado o ya venció.',
          },
        },
      },
      MemberList: {
        type: 'object',
        additionalProperties: false,
        required: ['data', 'nextCursor'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/Member' },
          },
          nextCursor: {
            type: 'string',
            nullable: true,
            description: 'Cursor opaco para solicitar la página siguiente; null al finalizar.',
          },
        },
      },
      RoleMemberList: {
        type: 'object',
        additionalProperties: false,
        required: ['data', 'nextCursor', 'total'],
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/Member' } },
          nextCursor: {
            type: 'string',
            nullable: true,
            description:
              'Cursor opaco (joinedAt, membershipId); null cuando no hay más filas en este snapshot.',
          },
          total: {
            type: 'integer',
            minimum: 0,
            description:
              'Total de miembros con asignación directa del rol en el servidor, independiente del cursor.',
          },
        },
      },
      CreateBan: {
        type: 'object',
        additionalProperties: false,
        required: ['userId'],
        properties: {
          userId: { type: 'string', format: 'uuid' },
          reason: {
            type: 'string',
            nullable: true,
            maxLength: MAX_BAN_REASON_LENGTH,
            description: 'Se recortan espacios; vacío equivale a null.',
          },
        },
      },
      Ban: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'serverId', 'userId', 'bannedBy', 'reason', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          bannedBy: { type: 'string', format: 'uuid' },
          reason: { type: 'string', nullable: true },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      BanList: {
        type: 'object',
        additionalProperties: false,
        required: ['data', 'nextCursor'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/Ban' },
          },
          nextCursor: {
            type: 'string',
            nullable: true,
            description: 'Cursor opaco para solicitar la página siguiente; null al finalizar.',
          },
        },
      },
      CreateReport: {
        type: 'object',
        additionalProperties: false,
        required: ['targetType', 'reason'],
        description: 'Con targetType MESSAGE va messageId; con USER va userId. Nunca los dos.',
        properties: {
          targetType: { type: 'string', enum: ['MESSAGE', 'USER'] },
          messageId: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_REPORT_REASON_LENGTH,
            description: 'Se recorta; no puede quedar vacío.',
          },
        },
      },
      ResolveReport: {
        type: 'object',
        additionalProperties: false,
        required: ['status'],
        properties: { status: { type: 'string', enum: ['RESOLVED', 'DISMISSED'] } },
      },
      Report: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'serverId',
          'reporterId',
          'targetType',
          'targetUserId',
          'messageId',
          'channelId',
          'messageContent',
          'reason',
          'status',
          'createdAt',
          'resolvedBy',
          'resolvedAt',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          reporterId: { type: 'string', format: 'uuid' },
          targetType: { type: 'string', enum: ['MESSAGE', 'USER'] },
          targetUserId: {
            type: 'string',
            format: 'uuid',
            description: 'Usuario reportado, o autor del mensaje reportado.',
          },
          messageId: { type: 'string', format: 'uuid', nullable: true },
          channelId: { type: 'string', format: 'uuid', nullable: true },
          messageContent: {
            type: 'string',
            nullable: true,
            description: 'Copia del texto al momento de reportar; null en reportes de usuario.',
          },
          reason: { type: 'string' },
          status: { type: 'string', enum: ['PENDING', 'RESOLVED', 'DISMISSED'] },
          createdAt: { type: 'string', format: 'date-time' },
          resolvedBy: { type: 'string', format: 'uuid', nullable: true },
          resolvedAt: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      ReportList: {
        type: 'object',
        additionalProperties: false,
        required: ['data', 'nextCursor'],
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/Report' } },
          nextCursor: {
            type: 'string',
            nullable: true,
            description: 'Cursor opaco para solicitar la página siguiente; null al finalizar.',
          },
        },
      },
      DossierServer: {
        type: 'object',
        required: ['id', 'name', 'ownerId', 'suspendedAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          ownerId: { type: 'string', format: 'uuid' },
          suspendedAt: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      StaffUserDossier: {
        type: 'object',
        required: ['memberships', 'reports', 'recentJoins', 'moderationActions'],
        properties: {
          memberships: {
            type: 'array',
            items: {
              type: 'object',
              required: ['id', 'joinedAt', 'server'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                joinedAt: { type: 'string', format: 'date-time' },
                server: { $ref: '#/components/schemas/DossierServer' },
              },
            },
          },
          recentJoins: {
            type: 'array',
            maxItems: 20,
            items: {
              type: 'object',
              required: ['id', 'joinedAt', 'leftAt', 'server'],
              properties: {
                id: { type: 'string', format: 'uuid' },
                joinedAt: { type: 'string', format: 'date-time' },
                leftAt: { type: 'string', format: 'date-time', nullable: true },
                server: { $ref: '#/components/schemas/DossierServer' },
              },
            },
          },
          reports: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'id',
                'targetType',
                'reporterId',
                'messageId',
                'channelId',
                'messageContent',
                'reason',
                'status',
                'createdAt',
                'resolvedAt',
                'resolvedBy',
                'server',
              ],
              properties: {
                id: { type: 'string', format: 'uuid' },
                targetType: { type: 'string', enum: ['USER', 'MESSAGE'] },
                reporterId: { type: 'string', format: 'uuid' },
                messageId: { type: 'string', format: 'uuid', nullable: true },
                channelId: { type: 'string', format: 'uuid', nullable: true },
                messageContent: { type: 'string', nullable: true },
                reason: { type: 'string' },
                status: { type: 'string', enum: ['PENDING', 'RESOLVED', 'DISMISSED'] },
                createdAt: { type: 'string', format: 'date-time' },
                resolvedAt: { type: 'string', format: 'date-time', nullable: true },
                resolvedBy: { type: 'string', format: 'uuid', nullable: true },
                server: { $ref: '#/components/schemas/DossierServer' },
              },
            },
          },
          moderationActions: {
            type: 'array',
            items: {
              type: 'object',
              required: [
                'id',
                'serverId',
                'serverName',
                'action',
                'actorId',
                'reason',
                'occurredAt',
                'until',
              ],
              properties: {
                id: { type: 'string', format: 'uuid' },
                serverId: { type: 'string', format: 'uuid' },
                serverName: { type: 'string', nullable: true },
                action: {
                  type: 'string',
                  enum: [
                    'SERVER_BANNED',
                    'SERVER_UNBANNED',
                    'SERVER_KICKED',
                    'TIMEOUT_APPLIED',
                    'TIMEOUT_REMOVED',
                  ],
                },
                actorId: { type: 'string', format: 'uuid', nullable: true },
                reason: { type: 'string', nullable: true },
                occurredAt: { type: 'string', format: 'date-time' },
                until: { type: 'string', format: 'date-time', nullable: true },
              },
            },
          },
        },
      },
      StaffServerDossier: {
        type: 'object',
        additionalProperties: false,
        required: ['server', 'reports', 'suspensions', 'moderationActions'],
        properties: {
          server: { $ref: '#/components/schemas/StaffServer' },
          suspensions: {
            type: 'array',
            items: { $ref: '#/components/schemas/StaffServerSuspension' },
          },
          reports: {
            type: 'array',
            items: { $ref: '#/components/schemas/StaffServerDossierReport' },
          },
          moderationActions: {
            type: 'array',
            items: { $ref: '#/components/schemas/StaffServerDossierAction' },
          },
        },
      },
      StaffServerDossierReport: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'targetType',
          'targetUserId',
          'reporterId',
          'messageId',
          'channelId',
          'messageContent',
          'reason',
          'status',
          'createdAt',
          'resolvedAt',
          'resolvedBy',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          targetType: { type: 'string', enum: ['USER', 'MESSAGE'] },
          targetUserId: { type: 'string', format: 'uuid' },
          reporterId: { type: 'string', format: 'uuid' },
          messageId: { type: 'string', format: 'uuid', nullable: true },
          channelId: { type: 'string', format: 'uuid', nullable: true },
          messageContent: { type: 'string', nullable: true },
          reason: { type: 'string' },
          status: { type: 'string', enum: ['PENDING', 'RESOLVED', 'DISMISSED'] },
          createdAt: { type: 'string', format: 'date-time' },
          resolvedAt: { type: 'string', format: 'date-time', nullable: true },
          resolvedBy: { type: 'string', format: 'uuid', nullable: true },
        },
      },
      StaffServerDossierAction: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'userId', 'action', 'actorId', 'reason', 'occurredAt', 'until'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          action: {
            type: 'string',
            enum: [
              'SERVER_BANNED',
              'SERVER_UNBANNED',
              'SERVER_KICKED',
              'TIMEOUT_APPLIED',
              'TIMEOUT_REMOVED',
            ],
          },
          actorId: { type: 'string', format: 'uuid', nullable: true },
          reason: { type: 'string', nullable: true },
          occurredAt: { type: 'string', format: 'date-time' },
          until: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      StaffServerActivity: {
        type: 'object',
        required: [
          'serverId',
          'period',
          'from',
          'to',
          'messagesSent',
          'activeMembers',
          'newMembers',
          'hasActivity',
        ],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          period: { type: 'string', enum: ['7d', '30d', '90d'] },
          from: { type: 'string', format: 'date-time' },
          to: { type: 'string', format: 'date-time' },
          messagesSent: { type: 'integer', minimum: 0 },
          activeMembers: { type: 'integer', minimum: 0 },
          newMembers: { type: 'integer', minimum: 0 },
          hasActivity: { type: 'boolean' },
          daily: {
            type: 'array',
            items: {
              type: 'object',
              required: ['date', 'messagesSent', 'newMembers'],
              properties: {
                date: { type: 'string', format: 'date' },
                messagesSent: { type: 'integer', minimum: 0 },
                newMembers: { type: 'integer', minimum: 0 },
                activeMembers: { type: 'integer', minimum: 0 },
              },
            },
          },
        },
      },
      StaffServer: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'name',
          'iconUrl',
          'ownerId',
          'memberCount',
          'createdAt',
          'status',
          'suspension',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          iconUrl: { type: 'string', nullable: true },
          ownerId: { type: 'string', format: 'uuid' },
          memberCount: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', format: 'date-time' },
          status: { type: 'string', enum: ['active', 'suspended'] },
          suspension: {
            allOf: [{ $ref: '#/components/schemas/StaffServerSuspension' }],
            nullable: true,
            description: 'Suspensión vigente; null si el servidor está activo.',
          },
        },
      },
      DeleteStaffServer: {
        type: 'object',
        additionalProperties: false,
        required: ['reason', 'confirmationName'],
        properties: {
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_DELETION_REASON_LENGTH,
            description: 'Obligatorio, queda en la auditoría. Se recortan espacios; vacío es 400.',
          },
          confirmationName: {
            type: 'string',
            minLength: 1,
            maxLength: SERVER_NAME_MAX_LENGTH,
            description:
              'Nombre exacto del servidor, sin normalizar (distingue mayúsculas y espacios).',
          },
        },
      },
      SuspendServer: {
        type: 'object',
        additionalProperties: false,
        required: ['reason'],
        properties: {
          reason: {
            type: 'string',
            minLength: 1,
            maxLength: MAX_SUSPENSION_REASON_LENGTH,
            description: 'Obligatorio. Se recortan espacios; vacío es 400.',
          },
        },
      },
      StaffServerSuspension: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'reason', 'suspendedBy', 'suspendedAt', 'reactivatedBy', 'reactivatedAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          reason: { type: 'string' },
          suspendedBy: { type: 'string', format: 'uuid' },
          suspendedAt: { type: 'string', format: 'date-time' },
          reactivatedBy: { type: 'string', format: 'uuid', nullable: true },
          reactivatedAt: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      StaffServerSuspensionList: {
        type: 'object',
        additionalProperties: false,
        required: ['data'],
        properties: {
          data: { type: 'array', items: { $ref: '#/components/schemas/StaffServerSuspension' } },
        },
      },
      StaffServerList: {
        type: 'object',
        additionalProperties: false,
        required: ['data', 'nextCursor'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/StaffServer' },
          },
          nextCursor: {
            type: 'string',
            nullable: true,
            description: 'Cursor opaco para solicitar la página siguiente; null al finalizar.',
          },
        },
      },
      SetMemberTimeout: {
        type: 'object',
        additionalProperties: false,
        required: ['durationSeconds'],
        properties: {
          durationSeconds: {
            type: 'integer',
            enum: [...MEMBER_TIMEOUT_DURATIONS_SECONDS],
            description: '60 s, 5 min, 10 min, 1 h, 1 día o 1 semana. Otro valor devuelve 400.',
          },
          reason: {
            type: 'string',
            nullable: true,
            maxLength: MAX_MEMBER_TIMEOUT_REASON_LENGTH,
            description:
              'Opcional; se recorta y una cadena vacía cuenta como null. No sale en eventos.',
          },
        },
      },
      MemberTimeout: {
        type: 'object',
        additionalProperties: false,
        required: ['userId', 'until'],
        properties: {
          userId: { type: 'string', format: 'uuid' },
          until: { type: 'string', format: 'date-time', description: 'Fin del aislamiento (UTC).' },
        },
      },
      MyMemberTimeout: {
        type: 'object',
        additionalProperties: false,
        required: ['timedOutUntil'],
        properties: {
          timedOutUntil: {
            type: 'string',
            format: 'date-time',
            nullable: true,
            description: 'Fin del aislamiento vigente (UTC), o null.',
          },
        },
      },
      MemberTimeoutUpdatedEvent: {
        type: 'object',
        additionalProperties: false,
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        description:
          'Exchange discordia.servers, routing key member.timeout.updated. Al aislar, reemplazar o levantar (until null). Es un aviso: los consumidores vuelven a consultar los permisos.',
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['member.timeout.updated'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: {
            type: 'object',
            additionalProperties: false,
            required: ['serverId', 'userId', 'until'],
            properties: {
              serverId: { type: 'string', format: 'uuid' },
              userId: { type: 'string', format: 'uuid' },
              until: { type: 'string', format: 'date-time', nullable: true },
            },
          },
        },
      },
      MemberTimeoutExpiredEvent: {
        type: 'object',
        additionalProperties: false,
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        description:
          'Exchange discordia.servers, routing key member.timeout.expired. Diferido: se publica cuando vence until (occurredAt = until). Puede llegar aunque el aislamiento se haya levantado o reemplazado: los consumidores vuelven a consultar los permisos.',
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['member.timeout.expired'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: {
            type: 'object',
            additionalProperties: false,
            required: ['serverId', 'userId'],
            properties: {
              serverId: { type: 'string', format: 'uuid' },
              userId: { type: 'string', format: 'uuid' },
            },
          },
        },
      },
      MembershipRevokedEvent: {
        type: 'object',
        additionalProperties: false,
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['membership.revoked'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: { $ref: '#/components/schemas/MembershipRevokedPayload' },
        },
      },
      MembershipRevokedPayload: {
        type: 'object',
        additionalProperties: false,
        required: ['membershipId', 'serverId', 'userId', 'revokedAt', 'reason'],
        properties: {
          membershipId: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          userId: { type: 'string', format: 'uuid' },
          revokedAt: { type: 'string', format: 'date-time' },
          reason: {
            type: 'string',
            enum: ['LEFT', 'BANNED', 'KICKED'],
            description:
              'LEFT: abandono. BANNED: ban. KICKED: expulsión sin impedir reingreso por invitación.',
          },
        },
      },
      OwnershipTransferredEvent: {
        type: 'object',
        additionalProperties: false,
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['ownership.transferred'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: { $ref: '#/components/schemas/OwnershipTransferredPayload' },
        },
      },
      OwnershipTransferredPayload: {
        type: 'object',
        additionalProperties: false,
        required: ['transferId', 'serverId', 'previousOwnerId', 'newOwnerId', 'transferredAt'],
        properties: {
          transferId: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          previousOwnerId: { type: 'string', format: 'uuid' },
          newOwnerId: { type: 'string', format: 'uuid' },
          transferredAt: { type: 'string', format: 'date-time' },
          requestedAt: {
            type: 'string',
            format: 'date-time',
            description:
              'Cuándo se pidió la transferencia. Siempre presente desde este cambio; los eventos anteriores que sigan en la outbox no lo traen.',
          },
        },
      },
      OwnershipTransferRequestedEvent: {
        type: 'object',
        additionalProperties: false,
        description:
          'Exchange discordia.servers, routing key ownership.transfer.requested. Solo cuando la solicitud se crea de verdad. occurredAt = requestedAt.',
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['ownership.transfer.requested'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: { $ref: '#/components/schemas/OwnershipTransferRequestedPayload' },
        },
      },
      OwnershipTransferRequestedPayload: {
        type: 'object',
        additionalProperties: false,
        required: ['transferId', 'serverId', 'fromOwnerId', 'toUserId', 'requestedAt'],
        properties: {
          transferId: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          fromOwnerId: { type: 'string', format: 'uuid' },
          toUserId: { type: 'string', format: 'uuid' },
          requestedAt: { type: 'string', format: 'date-time' },
        },
      },
      OwnershipTransferRejectedEvent: {
        type: 'object',
        additionalProperties: false,
        description:
          'Exchange discordia.servers, routing key ownership.transfer.rejected. occurredAt = resolvedAt.',
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['ownership.transfer.rejected'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: { $ref: '#/components/schemas/OwnershipTransferRejectedPayload' },
        },
      },
      OwnershipTransferRejectedPayload: {
        type: 'object',
        additionalProperties: false,
        required: [
          'transferId',
          'serverId',
          'fromOwnerId',
          'toUserId',
          'requestedAt',
          'resolvedAt',
        ],
        properties: {
          transferId: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          fromOwnerId: { type: 'string', format: 'uuid' },
          toUserId: { type: 'string', format: 'uuid' },
          requestedAt: { type: 'string', format: 'date-time' },
          resolvedAt: { type: 'string', format: 'date-time' },
        },
      },
      OwnershipTransferCancelledEvent: {
        type: 'object',
        additionalProperties: false,
        description:
          'Exchange discordia.servers, routing key ownership.transfer.cancelled. Uno por transferencia cancelada: por el owner o porque el destinatario dejó de ser miembro. occurredAt = resolvedAt.',
        required: ['eventId', 'type', 'occurredAt', 'payload'],
        properties: {
          eventId: { type: 'string', format: 'uuid' },
          type: { type: 'string', enum: ['ownership.transfer.cancelled'] },
          occurredAt: { type: 'string', format: 'date-time' },
          payload: { $ref: '#/components/schemas/OwnershipTransferCancelledPayload' },
        },
      },
      OwnershipTransferCancelledPayload: {
        type: 'object',
        additionalProperties: false,
        required: [
          'transferId',
          'serverId',
          'fromOwnerId',
          'toUserId',
          'requestedAt',
          'resolvedAt',
          'reason',
        ],
        properties: {
          transferId: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          fromOwnerId: { type: 'string', format: 'uuid' },
          toUserId: { type: 'string', format: 'uuid' },
          requestedAt: { type: 'string', format: 'date-time' },
          resolvedAt: { type: 'string', format: 'date-time' },
          reason: {
            type: 'string',
            enum: ['OWNER', 'RECIPIENT_LEFT', 'RECIPIENT_KICKED', 'RECIPIENT_BANNED'],
            description:
              'OWNER: la canceló el owner. RECIPIENT_LEFT / RECIPIENT_KICKED / RECIPIENT_BANNED: el destinatario abandonó, fue expulsado o vetado. Los consumidores deben tolerar valores nuevos.',
          },
        },
      },
      CreateOwnershipTransfer: {
        type: 'object',
        additionalProperties: false,
        required: ['recipientId'],
        properties: {
          recipientId: { type: 'string', format: 'uuid' },
        },
      },
      OwnershipTransfer: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'serverId',
          'fromOwnerId',
          'toUserId',
          'status',
          'createdAt',
          'resolvedAt',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          fromOwnerId: { type: 'string', format: 'uuid' },
          toUserId: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED'],
          },
          createdAt: { type: 'string', format: 'date-time' },
          resolvedAt: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      UserOwnershipTransferItem: {
        type: 'object',
        additionalProperties: false,
        required: [
          'id',
          'serverId',
          'serverName',
          'serverIconUrl',
          'fromOwnerId',
          'toUserId',
          'status',
          'createdAt',
          'resolvedAt',
        ],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          serverName: { type: 'string' },
          serverIconUrl: { type: 'string', nullable: true },
          fromOwnerId: { type: 'string', format: 'uuid' },
          toUserId: { type: 'string', format: 'uuid' },
          status: {
            type: 'string',
            enum: ['PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED'],
          },
          createdAt: { type: 'string', format: 'date-time' },
          resolvedAt: { type: 'string', format: 'date-time', nullable: true },
        },
      },
      UserOwnershipTransfers: {
        type: 'object',
        additionalProperties: false,
        required: ['data'],
        properties: {
          data: {
            type: 'array',
            items: { $ref: '#/components/schemas/UserOwnershipTransferItem' },
          },
        },
      },
      ProblemDetails: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'title', 'status', 'detail', 'instance'],
        properties: {
          type: { type: 'string', enum: ['about:blank'] },
          title: { type: 'string', description: 'Frase estándar del status HTTP.' },
          status: { type: 'integer', minimum: 400, maximum: 599 },
          detail: { type: 'string', description: 'Detalle seguro y específico del error.' },
          instance: {
            type: 'string',
            description: 'Pathname de la solicitud, sin query string.',
          },
          code: {
            type: 'string',
            description:
              'Código estable opcional; CHANNEL_PERMISSIONS_VERSION_CONFLICT distingue el conflicto optimista.',
          },
        },
      },
    },
  },
};
