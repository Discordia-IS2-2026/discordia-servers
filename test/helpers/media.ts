import { config } from '../../src/config/index.js';

/** A public URL of our media storage, as discordia-media returns it. */
export const mediaUrl = (objectKey: string): string => `${config.media.publicBaseUrl}/${objectKey}`;
