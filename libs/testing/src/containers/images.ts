export const IMAGES = {
  postgres: 'postgres:18-alpine',
  mongo: 'mongo:8',
  redis: 'redis:8-alpine',
  rabbitmq: 'rabbitmq:4-management-alpine',
} as const;

export type InfrastructureService = keyof typeof IMAGES;
