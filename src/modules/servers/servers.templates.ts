/**
 * Plantillas para crear un servidor con una estructura inicial de categorías y
 * canales (como "Comienza con una plantilla" en Discord).
 *
 * El catálogo vive acá y no en el cliente: web y mobile mandan solo el id de la
 * plantilla, así nadie puede armar estructuras arbitrarias con `POST /servers`.
 * `custom` ("Crear mi plantilla") mantiene los dos canales de siempre.
 */
export const SERVER_TEMPLATE_IDS = ['custom', 'gaming', 'friends', 'study', 'school'] as const;

export type ServerTemplateId = (typeof SERVER_TEMPLATE_IDS)[number];

export const DEFAULT_SERVER_TEMPLATE: ServerTemplateId = 'custom';

export interface TemplateChannel {
  name: string;
  type: 'TEXT' | 'VOICE';
}

export interface TemplateCategory {
  name: string;
  channels: readonly TemplateChannel[];
}

export interface ServerTemplate {
  /** Textos de la tarjeta en "Crear servidor" (los clientes los muestran tal cual). */
  title: string;
  emoji: string;
  description: string;
  /** Canales sueltos, fuera de cualquier categoría. */
  uncategorized: readonly TemplateChannel[];
  /** Categorías en el orden en que se muestran, cada una con sus canales. */
  categories: readonly TemplateCategory[];
}

const text = (name: string): TemplateChannel => ({ name, type: 'TEXT' });
const voice = (name: string): TemplateChannel => ({ name, type: 'VOICE' });

export const SERVER_TEMPLATES: Readonly<Record<ServerTemplateId, ServerTemplate>> = {
  custom: {
    title: 'Crear mi plantilla',
    emoji: '🛠️',
    description: 'Empieza con #general y un canal de voz, y armá el resto a tu gusto.',
    uncategorized: [text('general'), voice('general-voice')],
    categories: [],
  },
  gaming: {
    title: 'Juegos',
    emoji: '🎮',
    description: 'Información, canales de texto para clips y canales de voz para jugar.',
    uncategorized: [],
    categories: [
      { name: 'Información', channels: [text('bienvenida-y-reglas'), text('anuncios')] },
      { name: 'Canales de texto', channels: [text('general'), text('clips-y-destacados')] },
      { name: 'Canales de voz', channels: [voice('Sala de espera'), voice('Partida')] },
    ],
  },
  friends: {
    title: 'A mis amigos',
    emoji: '💗',
    description: 'Canales para charlar, juegos y música, y salas de voz para pasar el rato.',
    uncategorized: [],
    categories: [
      { name: 'Canales de texto', channels: [text('general'), text('juegos'), text('música')] },
      { name: 'Canales de voz', channels: [voice('Sala de estar'), voice('Streaming')] },
    ],
  },
  study: {
    title: 'Grupo de estudio',
    emoji: '🍎',
    description: 'Reglas y recursos, canales para tareas e ideas y dos salas de estudio.',
    uncategorized: [],
    categories: [
      { name: 'Información', channels: [text('bienvenida-y-reglas'), text('notas-y-recursos')] },
      {
        name: 'Canales de texto',
        channels: [text('general'), text('ayuda-con-tareas'), text('lluvia-de-ideas')],
      },
      {
        name: 'Canales de voz',
        channels: [voice('Sala de estudio 1'), voice('Sala de estudio 2')],
      },
    ],
  },
  school: {
    title: 'Club escolar',
    emoji: '📚',
    description: 'Anuncios y recursos, canales para eventos y salas para reuniones.',
    uncategorized: [],
    categories: [
      {
        name: 'Información',
        channels: [text('bienvenida-y-reglas'), text('anuncios'), text('recursos')],
      },
      {
        name: 'Canales de texto',
        channels: [text('general'), text('eventos'), text('fuera-de-tema')],
      },
      { name: 'Canales de voz', channels: [voice('Salón'), voice('Sala de reuniones')] },
    ],
  },
};

export const isServerTemplateId = (value: unknown): value is ServerTemplateId =>
  typeof value === 'string' && (SERVER_TEMPLATE_IDS as readonly string[]).includes(value);

export interface ServerTemplateResponseDto extends ServerTemplate {
  id: ServerTemplateId;
}

/**
 * Catálogo para `GET /servers/templates`, en el orden en que se muestra:
 * `custom` ("Crear mi plantilla") primero y después las predeterminadas.
 */
export const listServerTemplates = (): { data: ServerTemplateResponseDto[] } => ({
  data: SERVER_TEMPLATE_IDS.map((id) => ({ id, ...SERVER_TEMPLATES[id] })),
});
