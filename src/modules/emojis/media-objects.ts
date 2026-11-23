import { HttpError } from '../../http/errors.js';

/** Lo que media sabe de un archivo ya subido (GET /media/objects/{key}). */
export interface StoredMediaObject {
  sizeBytes: number;
  contentType: string;
}

/** El acceso a discordia-media que necesitan los emojis. */
export interface MediaObjects {
  /** Tamaño y tipo reales, o null si el archivo no existe. */
  find(objectKey: string): Promise<StoredMediaObject | null>;
  /** Best effort: un archivo que no se pudo borrar solo queda huérfano. */
  delete(objectKey: string): Promise<void>;
}

const mediaUnavailable = () => new HttpError(503, 'media is unavailable');

export class HttpMediaObjects implements MediaObjects {
  constructor(
    private readonly baseUrl: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  async find(objectKey: string): Promise<StoredMediaObject | null> {
    let response: Response;
    try {
      response = await this.request(`${this.baseUrl}/media/objects/${objectKey}`, {
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      throw mediaUnavailable();
    }
    if (response.status === 404) return null;
    if (!response.ok) throw mediaUnavailable();
    const body: unknown = await response.json().catch(() => null);
    if (typeof body !== 'object' || body === null) throw mediaUnavailable();
    const data = body as Record<string, unknown>;
    if (typeof data.size_bytes !== 'number' || typeof data.content_type !== 'string') {
      throw mediaUnavailable();
    }
    return { sizeBytes: data.size_bytes, contentType: data.content_type };
  }

  async delete(objectKey: string): Promise<void> {
    try {
      await this.request(`${this.baseUrl}/media/${objectKey}`, {
        method: 'DELETE',
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // Huérfano en el bucket; la carga igual quedó rechazada.
    }
  }
}
