import 'dotenv/config';

export type NodeEnv = 'development' | 'test' | 'production';

const NODE_ENV = (process.env.NODE_ENV ?? 'development') as NodeEnv;

export interface AppConfig {
  nodeEnv: NodeEnv;
  logLevel: string;
  port: number;
  healthPort: number;
  jwtSecret: string;
  database: {
    url: string;
  };
  rabbitmq: {
    url: string;
    exchange: string;
  };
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

export const config: AppConfig = {
  nodeEnv: NODE_ENV,
  logLevel: process.env.LOG_LEVEL ?? 'info',
  port: intFromEnv('PORT', 4020),
  healthPort: intFromEnv('HEALTH_PORT', 4021),
  jwtSecret: process.env.JWT_SECRET ?? '',

  database: {
    url: requiredEnv('DATABASE_URL'),
  },
  rabbitmq: {
    url: requiredEnv('RABBITMQ_URL'),
    exchange: process.env.RABBITMQ_SERVERS_EXCHANGE ?? 'discordia.servers',
  },
};
