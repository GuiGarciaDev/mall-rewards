import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { IMAGES } from './images';

export function startRabbitMq(): Promise<StartedRabbitMQContainer> {
  return new RabbitMQContainer(IMAGES.rabbitmq).start();
}
