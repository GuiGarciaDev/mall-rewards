import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { IMAGES } from './images';

export function startRedis(): Promise<StartedRedisContainer> {
  return new RedisContainer(IMAGES.redis).start();
}
