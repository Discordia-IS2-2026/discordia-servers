import 'dotenv/config';

export type NodeEnv = 'development' | 'test' | 'production';

const NODE_ENV = (process.env.NODE_ENV ?? 'development') as NodeEnv;

export interface AppConfig {
  nodeEnv: NodeEnv;
  logLevel: string;
  port: number;
  healthPort: number;
  jwtSecret: string;
  redisUrl: string;
  rabbitAuthPort: number;
  database: {
    url: string;
  };
  rabbitmq: {
    url: string;
    exchange: string;
    managementUrl: string;
  };
  media: {
    /** Base of media's public URLs (its STORAGE_PUBLIC_BASE_URL), without a trailing slash. */
    publicBaseUrl: string;
    /**
     * Base interna de discordia-media. Los emojis personalizados se validan contra
     * el archivo real (GET /media/objects/{key}) y se borran si la carga se rechaza.
     */
    serviceUrl: string;
  };
  /** Base de discordia-messaging para leer un mensaje reportado (GET /internal/messages/:id). */
  messagingServiceUrl: string;
  /** Boosts: cobra el precio en puntos (POST /internal/boosts/charges). */
  billingServiceUrl: string;
}

const intFromEnv = (name: string, fallback: number): number => {
  const raw = process.env[name];

  if (raw === undefined || raw === '') {
    return fallback;
  }

  const value = Number.parseInt(raw, 10);

  if (Number.isNaN(value)) {
    throw new Error(`Invalid value for ${name}: expected an integer, got "${raw}"`);
  }

  return value;
};

// Helper function to get required environment variables, throwing an error if they are missing
const requiredEnv = (name: string): string => {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return value;
};

/**
 * Server icons and banners must live under this base. Normalized with the WHATWG
 * URL parser so it compares with the stored URLs the same way (host case, port).
 */
export const parseMediaPublicBaseUrl = (raw: string): string => {
  const url = URL.parse(raw);
  if (
    !url ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `Invalid value for MEDIA_PUBLIC_BASE_URL: expected an http(s) URL without credentials, query or fragment, got "${raw}"`,
    );
  }
  return url.href.replace(/\/+$/, '');
};

export const config: AppConfig = {
  nodeEnv: NODE_ENV,
  logLevel: process.env.LOG_LEVEL ?? 'info',
  port: intFromEnv('PORT', 4020),
  healthPort: intFromEnv('HEALTH_PORT', 4021),
  jwtSecret: process.env.JWT_SECRET ?? '',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  rabbitAuthPort: intFromEnv('RABBITMQ_AUTH_PORT', 4022),

  database: {
    url: requiredEnv('DATABASE_URL'),
  },
  rabbitmq: {
    url: requiredEnv('RABBITMQ_URL'),
    exchange: process.env.RABBITMQ_SERVERS_EXCHANGE ?? 'discordia.servers',
    managementUrl: process.env.RABBITMQ_MANAGEMENT_URL ?? 'http://localhost:15672',
  },
  media: {
    publicBaseUrl: parseMediaPublicBaseUrl(requiredEnv('MEDIA_PUBLIC_BASE_URL')),
    serviceUrl: (process.env.MEDIA_SERVICE_URL ?? 'http://localhost:8001').replace(/\/+$/, ''),
  },
  messagingServiceUrl: (process.env.MESSAGING_SERVICE_URL ?? 'http://localhost:4030').replace(
    /\/+$/,
    '',
  ),
  billingServiceUrl: (process.env.BILLING_SERVICE_URL ?? 'http://localhost:4060').replace(
    /\/+$/,
    '',
  ),
};
