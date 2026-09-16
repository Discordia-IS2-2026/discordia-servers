import { SERVER_NAME_MAX_LENGTH } from '../modules/servers/servers.constants.js';

const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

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
      'API de servidores y canales. La identidad X-User-Id es temporal y no constituye autenticación verificada.',
  },
  servers: [{ url: '/', description: 'Servidor actual' }],
  tags: [{ name: 'Servidores' }, { name: 'Canales' }, { name: 'Salud' }],
  paths: {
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
    '/servers/{serverId}/channels': {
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
            headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } },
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
  },
  components: {
    securitySchemes: {
      MockUserId: {
        type: 'apiKey',
        in: 'header',
        name: 'X-User-Id',
        description: 'Ingresar el UUID del owner del servidor. Identidad mock temporal.',
      },
    },
    schemas: {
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
        required: ['id', 'serverId', 'name', 'type', 'categoryId', 'position', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' },
          type: { type: 'string', enum: ['TEXT', 'VOICE'] },
          categoryId: { type: 'string', format: 'uuid', nullable: true },
          position: { type: 'integer', minimum: 0 },
          createdAt: { type: 'string', format: 'date-time' },
        },
      },
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
    },
  },
};
