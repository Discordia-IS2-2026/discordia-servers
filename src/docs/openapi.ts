const errorResponse = (description: string) => ({
  description,
  content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
});

const statusResponse = (status: string) => ({
  description: status,
  content: { 'application/json': { schema: {
    type: 'object', required: ['status'], properties: { status: { type: 'string', enum: [status] } },
  } } },
});

export const openapi = {
  openapi: '3.0.3',
  info: {
    title: 'Discordia Servers API', version: '0.1.0',
    description: 'API de servidores y canales. La identidad X-User-Id es temporal y no constituye autenticación verificada.',
  },
  servers: [{ url: '/', description: 'Servidor actual' }],
  tags: [{ name: 'Canales' }, { name: 'Salud' }],
  paths: {
    '/servers/{serverId}/channels/{channelId}': { delete: {
      tags: ['Canales'], operationId: 'deleteChannel', summary: 'Eliminar un canal con confirmación explícita',
      description: 'Solo el propietario puede eliminar canales mientras no existan roles. Elimina el canal permanentemente y reordena su grupo. La eliminación del historial está pendiente de la integración con mensajes.',
      security: [{ MockUserId: [] }],
      parameters: ['serverId', 'channelId'].map((name) => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } })),
      requestBody: { required: true, content: { 'application/json': { schema: {
        type: 'object', additionalProperties: false, required: ['confirm'], properties: { confirm: { type: 'boolean', enum: [true] } },
      } } } },
      responses: {
        '204': { description: 'Canal eliminado; sin cuerpo' },
        '400': errorResponse('Confirmación ausente o inválida; UUID o JSON inválido'),
        '401': errorResponse('Identidad ausente o inválida'),
        '403': errorResponse('Solo el propietario puede eliminar canales'),
        '404': errorResponse('Servidor o canal inexistente en ese servidor'),
        '413': errorResponse('Cuerpo mayor a 16 KiB'),
        '415': errorResponse('Content-Type debe ser application/json'),
        '500': errorResponse('Error interno'),
      },
    }, patch: {
      tags: ['Canales'], operationId: 'updateChannel', summary: 'Editar nombre y tema de un canal',
      description: 'Solo el propietario del servidor puede editar el canal mientras no existan roles. Los campos omitidos se conservan. topic admite null o texto vacío para quitar el tema. Los nombres son únicos por servidor y categoría y distinguen mayúsculas.',
      security: [{ MockUserId: [] }],
      parameters: ['serverId', 'channelId'].map((name) => ({ name, in: 'path', required: true, schema: { type: 'string', format: 'uuid' } })),
      requestBody: { required: true, content: { 'application/json': { schema: { $ref: '#/components/schemas/UpdateChannel' } } } },
      responses: {
        '200': { description: 'Canal actualizado', content: { 'application/json': { schema: { $ref: '#/components/schemas/Channel' } } } },
        '400': errorResponse('UUID, JSON o campos inválidos'),
        '401': errorResponse('Identidad ausente o inválida'),
        '403': errorResponse('Se requieren permisos de administración del servidor'),
        '404': errorResponse('Servidor o canal inexistente en ese servidor'),
        '405': { ...errorResponse('Método no permitido'), headers: { Allow: { schema: { type: 'string', enum: ['PATCH, DELETE'] } } } },
        '409': errorResponse('Nombre duplicado en la categoría'),
        '413': errorResponse('Cuerpo mayor a 16 KiB'),
        '415': errorResponse('Content-Type debe ser application/json'),
        '500': errorResponse('Error interno'),
      },
    } },
    '/livez': { get: {
      tags: ['Salud'], operationId: 'liveness', summary: 'Comprobar que la API está activa',
      responses: { '200': statusResponse('ok') },
    } },
    '/readyz': { get: {
      tags: ['Salud'], operationId: 'readiness', summary: 'Comprobar la conexión con PostgreSQL',
      responses: { '200': statusResponse('ready'), '503': statusResponse('not ready') },
    } },
    '/servers/{serverId}/channels': { post: {
      tags: ['Canales'], operationId: 'createChannel', summary: 'Crear un canal de texto o voz',
      description: 'Solo el dueño del servidor puede crear canales. El nombre debe ser único dentro del mismo servidor y categoría; la comparación distingue mayúsculas y minúsculas y quita espacios externos. Sin position se agrega al final; con position se desplazan los siguientes canales del mismo grupo. Los canales sin categoría forman su propio grupo. El cuerpo admite hasta 16 KiB.',
      security: [{ MockUserId: [] }],
      parameters: [{ name: 'serverId', in: 'path', required: true, description: 'UUID de un servidor existente', schema: { type: 'string', format: 'uuid' } }],
      requestBody: {
        required: true,
        content: { 'application/json': {
          schema: { $ref: '#/components/schemas/CreateChannel' },
          examples: {
            text: { summary: 'Texto al final, sin categoría', value: { name: 'general', type: 'TEXT' } },
            voice: { summary: 'Voz al principio, sin categoría', value: { name: 'Reuniones', type: 'VOICE', position: 0 } },
            category: { summary: 'Dentro de una categoría (reemplazar UUID)', value: { name: 'consultas', type: 'TEXT', categoryId: '33333333-3333-4333-8333-333333333333' } },
          },
        } },
      },
      responses: {
        '201': { description: 'Canal creado', content: { 'application/json': { schema: { $ref: '#/components/schemas/Channel' } } } },
        '400': errorResponse('JSON, UUID o campos inválidos; posición posterior al final; categoría inexistente o de otro servidor'),
        '401': errorResponse('X-User-Id ausente o inválido'),
        '403': errorResponse('El usuario no es el dueño del servidor'),
        '404': errorResponse('Servidor inexistente'),
        '405': { ...errorResponse('Método no permitido'), headers: { Allow: { schema: { type: 'string', enum: ['POST'] } } } },
        '409': errorResponse('Nombre duplicado en el mismo servidor y categoría (distinguiendo mayúsculas), referencia modificada o posiciones agotadas'),
        '413': errorResponse('Cuerpo mayor a 16 KiB'),
        '415': errorResponse('Content-Type debe ser application/json'),
        '500': errorResponse('Error interno'),
      },
    } },
  },
  components: {
    securitySchemes: {
      MockUserId: { type: 'apiKey', in: 'header', name: 'X-User-Id', description: 'Ingresar el UUID del owner del servidor. Identidad mock temporal.' },
    },
    schemas: {
      UpdateChannel: {
        type: 'object', additionalProperties: false, minProperties: 1,
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100 },
          topic: { type: 'string', nullable: true, maxLength: 1024 },
        },
      },
      CreateChannel: {
        type: 'object', additionalProperties: false, required: ['name', 'type'],
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 100, description: 'Se quitan los espacios externos. Debe ser único dentro del servidor y categoría; distingue mayúsculas y minúsculas.' },
          type: { type: 'string', enum: ['TEXT', 'VOICE'] },
          categoryId: { type: 'string', format: 'uuid', nullable: true, description: 'Opcional. Debe pertenecer al mismo servidor. Null significa sin categoría.' },
          position: { type: 'integer', minimum: 0, maximum: 2147483647, description: 'Opcional, desde 0 hasta el final del grupo. Si se omite, agrega al final.' },
        },
      },
      Channel: {
        type: 'object', required: ['id', 'serverId', 'name', 'type', 'categoryId', 'position', 'createdAt'],
        properties: {
          id: { type: 'string', format: 'uuid' }, serverId: { type: 'string', format: 'uuid' },
          name: { type: 'string' }, type: { type: 'string', enum: ['TEXT', 'VOICE'] },
          topic: { type: 'string', nullable: true, maxLength: 1024 },
          categoryId: { type: 'string', format: 'uuid', nullable: true },
          position: { type: 'integer', minimum: 0 }, createdAt: { type: 'string', format: 'date-time' },
        },
      },
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
    },
  },
};
