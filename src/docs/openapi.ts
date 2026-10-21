import { SERVER_NAME_MAX_LENGTH } from '../modules/servers/servers.constants.js';
import { MAX_BAN_REASON_LENGTH } from '../modules/bans/dtos/create-ban.dto.js';
import { DEFAULT_BANS_LIMIT, MAX_BANS_LIMIT } from '../modules/bans/dtos/list-bans.dto.js';
import { VALID_PERMISSIONS } from '../modules/roles/permissions.js';
import {
  DEFAULT_MEMBERS_LIMIT,
  MAX_MEMBERS_LIMIT,
} from '../modules/memberships/dtos/list-members.dto.js';
import { MAX_MENTION_IDS } from '../modules/memberships/dtos/resolve-mentions.dto.js';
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
    { name: 'Canales' },
    { name: 'Roles' },
    { name: 'Invitaciones' },
    { name: 'Salud' },
    { name: 'Staff' },
  ],
  paths: {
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
          'Owner o ADMINISTRATOR base. Reemplaza allow y deny; ambos arrays son obligatorios, aceptan vacío y normalizan duplicados. Un permiso no puede estar en ambos. DENY se aplica primero y ALLOW después entre todos los roles asignados. Owner/ADMINISTRATOR base hacen bypass.',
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
    '/servers/{serverId}/roles/{roleId}/permissions': {
      put: {
        tags: ['Roles'],
        operationId: 'updateRolePermissions',
        summary: 'Reemplazar los permisos de un rol',
        description:
          'Owner o miembro con ADMINISTRATOR efectivo. Reemplaza el conjunto completo; [] es válido y duplicados se normalizan y ordenan. No permite quitar ADMINISTRATOR de un rol asignado al propio actor, incluso si es owner o tiene otro rol administrador. Cambia los permisos derivados al leer los roles actuales; sin integración con Channels/Voice/Bans ni invalidación de sesiones.',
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
        summary: 'Asignar un rol a un miembro (solo owner)',
        description:
          'Sin body. Idempotente: una relación existente devuelve 204 sin duplicarla. Membership y Role deben pertenecer al servidor. No emite eventos ni modifica permisos de otros módulos.',
        security: [{ MockUserId: [] }],
        responses: {
          '204': { description: 'Rol asignado o relación ya existente; sin body' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el owner puede asignar roles'),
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
        summary: 'Quitar un rol a un miembro (solo owner)',
        description:
          'Sin body. Idempotente: si no existe la relación devuelve 204. Valida que Membership y Role aún existan en el servidor. Elimina exclusivamente esa asignación, no el rol ni otras asignaciones. No emite eventos.',
        security: [{ MockUserId: [] }],
        responses: {
          '204': { description: 'Asignación eliminada o ya ausente; sin body' },
          '400': errorResponse('UUID inválido'),
          '401': errorResponse('Identidad ausente o inválida'),
          '403': errorResponse('Solo el owner puede quitar roles'),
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
        summary: 'Crear un rol (solo owner)',
        description:
          'SCRUM-25: crea un rol al final del orden del servidor con permissions vacío. La autorización y la creación se ejecutan en una transacción serializable. No asigna roles, no calcula permisos efectivos y no genera eventos.',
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
          '403': errorResponse('Solo el owner puede crear roles'),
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
          'Owner o miembro con ADMINISTRATOR en sus permisos base. Reemplaza el conjunto completo; [] es válido y deja sin permisos a los miembros sin rol. Se valida contra el catálogo VALID_PERMISSIONS. Es el mecanismo por el que un moderador quita MENTION_ROLES a los miembros que no lo tengan por un rol.',
        security: [{ MockUserId: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/UpdateRolePermissions' } },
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
    '/servers/{serverId}': {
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
            headers: { Allow: { schema: { type: 'string', enum: ['DELETE'] } } },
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
    '/internal/channels/{channelId}/membership': {
      get: {
        tags: ['Canales'],
        operationId: 'checkChannelMembership',
        summary: 'Comprobar acceso de un usuario a un canal',
        description:
          'Consulta interna: permisos base de roles, luego overrides de esos roles para este canal. Se aplican todos los DENY y después todos los ALLOW: ALLOW gana. Owner o ADMINISTRATOR base obtiene todo el catálogo sin overrides. Sin roles o Membership devuelve []. allowed equivale a VIEW_CHANNEL aunque existan otros permisos. serverId/channelType se conservan y no filtran permisos por TEXT/VOICE. Consumidores deben comprobar allowed y el permiso específico. No invalida sesiones. Ruta solo interna; userId es el sujeto consultado.',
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
                  required: ['allowed', 'serverId', 'channelType', 'permissions'],
                  properties: {
                    allowed: {
                      type: 'boolean',
                      description: 'True si y solo si permissions incluye VIEW_CHANNEL.',
                    },
                    serverId: {
                      type: 'string',
                      format: 'uuid',
                      description: 'Servidor al que pertenece el canal.',
                    },
                    channelType: {
                      type: 'string',
                      enum: ['TEXT', 'VOICE'],
                      description: 'Tipo del canal (v2). Voice exige VOICE.',
                    },
                    permissions: {
                      type: 'array',
                      items: { type: 'string', enum: [...VALID_PERMISSIONS] },
                      description:
                        'Base de roles menos DENY más ALLOW del canal; ALLOW gana. Owner o ADMINISTRATOR base recibe todo el catálogo. Puede ser no vacío con allowed=false.',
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
                    },
                  },
                  outsider: {
                    value: {
                      allowed: false,
                      serverId: '11111111-1111-4111-8111-111111111111',
                      channelType: 'VOICE',
                      permissions: [],
                    },
                  },
                  noViewPermission: {
                    value: {
                      allowed: false,
                      serverId: '11111111-1111-4111-8111-111111111111',
                      channelType: 'TEXT',
                      permissions: ['SEND_MESSAGES'],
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
        description: `Crea atómicamente el servidor, la membresía del owner y los canales iniciales general (TEXT) y general-voice (VOICE). El nombre se guarda sin espacios externos y admite hasta ${SERVER_NAME_MAX_LENGTH} caracteres por decisión del equipo. iconUrl es solo una referencia opcional ya obtenida desde el servicio de media. El cuerpo admite hasta 16 KiB.`,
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
                    iconUrl: 'https://media.discordia.test/server-icon.png',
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
            `JSON o campos inválidos; el nombre debe contener entre 1 y ${SERVER_NAME_MAX_LENGTH} caracteres e iconUrl debe ser un string no vacío o null`,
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
    '/servers/{serverId}/bans': {
      get: {
        tags: ['Baneos'],
        operationId: 'listServerBans',
        summary: 'Listar baneos de un servidor',
        description:
          'Requiere permiso para ver baneos. Mientras no existan roles solo el owner lo tiene (OwnerOnlyBanPermissionChecker). Ordenado de forma estable por createdAt e id.',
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
          'Requiere permiso de moderación; mientras no existan roles solo el owner lo tiene. Nadie puede banearse a sí mismo (400) y el owner no puede ser baneado (409). En una transacción serializable crea el ServerBan, elimina la Membership si existe, cancela la transferencia de ownership PENDING hacia el usuario y registra membership.revoked con reason BANNED (solo si existía Membership). Mientras el ban exista, el usuario no puede unirse con ninguna invitación. Es idempotente: si el usuario ya estaba baneado devuelve 200 con el ban existente, sin efectos ni eventos.',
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
          '403': errorResponse('Sin permiso para banear en el servidor'),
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
          'Requiere permiso de moderación; mientras no existan roles solo el owner lo tiene. Elimina el ServerBan: el usuario puede volver a unirse con una invitación válida, pero no se lo re-agrega automáticamente. No genera eventos.',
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
    '/servers/{serverId}/channels': {
      get: {
        tags: ['Canales'],
        operationId: 'listChannels',
        summary: 'Consultar los canales del servidor',
        description:
          'Disponible para el propietario y los miembros. Devuelve todos los canales, agrupados por categoryId (sin categoría primero) y ordenados por posición e ID.',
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
            description: 'Lista de canales; vacía si no hay canales',
            content: {
              'application/json': {
                schema: { type: 'array', items: { $ref: '#/components/schemas/Channel' } },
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
          'Solo el propietario del servidor puede editar el canal mientras no existan roles. Los campos omitidos se conservan. topic admite null o texto vacío para quitar el tema. Los nombres son únicos por servidor y categoría y distinguen mayúsculas.',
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
          '403': errorResponse('Solo el propietario puede editar canales'),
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
    '/servers/{serverId}/invites': {
      post: {
        tags: ['Invitaciones'],
        operationId: 'createInvitation',
        summary: 'Crear una invitación',
        description:
          'Genera un código bearer criptográficamente seguro. La expiración y el límite de usos son opcionales. La autorización usa temporalmente un checker dummy que permite todas las operaciones. No consume la invitación ni crea membresías.',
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
          'Solo el propietario actual puede iniciar una transferencia hacia un miembro del servidor. La solicitud se crea con estado PENDING y no modifica el ownership ni las membresías. El destinatario debe aceptar expresamente para convertirse en el nuevo propietario. Solo puede existir una transferencia pendiente por servidor y no existe expiración automática. Repetir la solicitud al mismo destinatario devuelve 200 con la solicitud existente. Iniciar una solicitud hacia otro destinatario mientras existe una pendiente devuelve 409 Conflict. La creación de la solicitud no genera el evento ownership.transferred.',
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
          'Solo el destinatario de la transferencia puede rechazarla. Marca la transferencia como REJECTED sin modificar el ownerId del servidor ni emitir eventos. Es idempotente ante reintentos.',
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
          'Solo el owner actual que inició la transferencia puede cancelarla. Marca la transferencia como CANCELLED, liberando el slot de transferencia pendiente del servidor para poder iniciar otra. Es idempotente ante reintentos autorizados.',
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
      ChannelRolePermissionsInput: {
        type: 'object',
        additionalProperties: false,
        required: ['allow', 'deny'],
        description:
          'No se permite intersección entre allow y deny; duplicados se normalizan y ordenan.',
        properties: {
          allow: { type: 'array', items: { type: 'string', enum: [...VALID_PERMISSIONS] } },
          deny: { type: 'array', items: { type: 'string', enum: [...VALID_PERMISSIONS] } },
        },
      },
      ChannelRolePermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['channelId', 'roleId', 'allow', 'deny'],
        properties: {
          channelId: { type: 'string', format: 'uuid' },
          roleId: { type: 'string', format: 'uuid' },
          allow: { type: 'array', items: { type: 'string', enum: [...VALID_PERMISSIONS] } },
          deny: { type: 'array', items: { type: 'string', enum: [...VALID_PERMISSIONS] } },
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
      DefaultPermissions: {
        type: 'object',
        additionalProperties: false,
        required: ['serverId', 'permissions', 'canManage', 'actorPermissions'],
        properties: {
          serverId: { type: 'string', format: 'uuid' },
          permissions: {
            type: 'array',
            items: { type: 'string', enum: [...VALID_PERMISSIONS] },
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
          position: { type: 'integer', minimum: 0, maximum: 2147483647 },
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
              'Referencia opcional persistida sin validar MIME, tamaño ni contenido del archivo.',
          },
        },
      },
      Server: {
        type: 'object',
        required: ['id', 'name', 'iconUrl', 'ownerId', 'createdAt', 'updatedAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          iconUrl: { type: 'string', nullable: true },
          ownerId: { type: 'string', format: 'uuid' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      ServerListItem: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'name', 'iconUrl', 'ownerId', 'status'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          iconUrl: { type: 'string', nullable: true },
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
            enum: ['LEFT', 'BANNED'],
            description: 'LEFT: el usuario abandonó el servidor. BANNED: fue baneado.',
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
        },
      },
    },
  },
};
