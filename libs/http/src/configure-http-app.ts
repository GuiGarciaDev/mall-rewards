import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, type OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import type { IdGenerator } from '@mall/kernel';
import type { Logger } from '@mall/logger';
import { correlationIdMiddleware } from './correlation-id.middleware';
import { type ErrorMapper, ProblemDetailsFilter } from './problem-details.filter';
import { createValidationPipe } from './validation';

export interface HttpAppOptions {
  logger: Logger;
  idGenerator: IdGenerator;
  errorMapper?: ErrorMapper;
}

export function configureHttpApp(app: INestApplication, options: HttpAppOptions): void {
  app.use(correlationIdMiddleware(options.idGenerator, options.logger));
  app.useGlobalPipes(createValidationPipe());
  app.useGlobalFilters(new ProblemDetailsFilter(options.logger, options.errorMapper));
  app.enableShutdownHooks();
}

export interface OpenApiOptions {
  title: string;
  description: string;
  version: string;
  path?: string;
}

export function setupOpenApi(app: INestApplication, options: OpenApiOptions): OpenAPIObject {
  const path = options.path ?? 'docs';
  const config = new DocumentBuilder()
    .setTitle(options.title)
    .setDescription(options.description)
    .setVersion(options.version)
    .addBearerAuth()
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup(path, app, document, { jsonDocumentUrl: `${path}/json` });
  return document;
}
