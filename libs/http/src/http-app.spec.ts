import {
  Body,
  ConflictException,
  Controller,
  Get,
  type INestApplication,
  Module,
  NotFoundException,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ApiProperty, type OpenAPIObject } from '@nestjs/swagger';
import { createLogger, currentCorrelationId, MemoryDestination } from '@mall/logger';
import { SequentialIdGenerator } from '@mall/testing';
import { Type } from 'class-transformer';
import { IsEmail, IsString, MinLength, ValidateNested } from 'class-validator';
import request from 'supertest';
import { configureHttpApp, setupOpenApi } from './configure-http-app';
import { ProblemException } from './problem-exception';

class AddressDto {
  @ApiProperty()
  @IsString()
  street!: string;
}

class SignUpDto {
  @ApiProperty()
  @IsEmail()
  email!: string;

  @ApiProperty()
  @IsString()
  @MinLength(8)
  password!: string;

  @ApiProperty({ type: AddressDto })
  @ValidateNested()
  @Type(() => AddressDto)
  address!: AddressDto;
}

class UnknownDomainError extends Error {}
class MappedDomainError extends Error {}

@Controller('samples')
class SampleController {
  @Post()
  create(@Body() body: SignUpDto): { body: SignUpDto; correlationId: string | undefined } {
    return { body, correlationId: currentCorrelationId() };
  }

  @Get('conflict')
  conflict(): never {
    throw new ConflictException('Already exists.');
  }

  @Get('unavailable')
  unavailable(): never {
    throw new ServiceUnavailableException('database host db-internal:5432 is down');
  }

  @Get('upstream-down')
  upstreamDown(): never {
    throw new ProblemException(503, 'The purchases service is unavailable.', {
      headers: { 'Retry-After': '30' },
    });
  }

  @Get('too-many')
  tooMany(): never {
    throw new ProblemException(429, 'Too many requests.', { headers: { 'Retry-After': '7' } });
  }

  @Get('crash')
  crash(): never {
    throw new UnknownDomainError('secret internal detail');
  }

  @Get('mapped')
  mapped(): never {
    throw new MappedDomainError('mapped');
  }

  @Get('message-list')
  messageList(): never {
    throw new ConflictException({ message: ['first', 'second'] });
  }

  @Get('no-message')
  noMessage(): never {
    throw new ConflictException({ reason: 'none' });
  }
}

@Module({ controllers: [SampleController] })
class SampleModule {}

const validBody = { email: 'ana@example.com', password: 'secret-123', address: { street: 'Main' } };

describe('configureHttpApp', () => {
  let app: INestApplication;
  let destination: MemoryDestination;
  let document: OpenAPIObject;

  beforeEach(async () => {
    destination = new MemoryDestination();
    const moduleRef = await Test.createTestingModule({ imports: [SampleModule] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureHttpApp(app, {
      logger: createLogger({ service: 'sample', destination }),
      idGenerator: new SequentialIdGenerator(),
      errorMapper: (error) =>
        error instanceof MappedDomainError ? new NotFoundException('Mapped to 404.') : undefined,
    });
    document = setupOpenApi(app, { title: 'Sample', description: 'Sample API', version: '1.0.0' });
    await app.init();
  });

  afterEach(async () => {
    await app.close();
  });

  it('NFR-G11: accepts a valid body', async () => {
    const response = await request(app.getHttpServer()).post('/samples').send(validBody);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ body: validBody });
  });

  it('NFR-G11: rejects unknown fields, including nested ones, with RFC 7807 details', async () => {
    const response = await request(app.getHttpServer())
      .post('/samples')
      .send({ ...validBody, role: 'ADMIN', address: { street: 'Main', extra: true } });

    expect(response.status).toBe(400);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'The request contains invalid fields.',
      instance: '/samples',
      correlationId: '00000000-0000-4000-8000-000000000001',
      errors: [
        { field: 'role', messages: ['property role should not exist'] },
        { field: 'address.extra', messages: ['property extra should not exist'] },
      ],
    });
  });

  it('NFR-G11: reports each invalid field without echoing the rejected value', async () => {
    const response = await request(app.getHttpServer())
      .post('/samples')
      .send({ email: 'not-an-email', password: 'short-p', address: {} });

    expect(response.status).toBe(400);
    expect(response.body.errors).toEqual([
      { field: 'email', messages: ['email must be an email'] },
      {
        field: 'password',
        messages: ['password must be longer than or equal to 8 characters'],
      },
      { field: 'address.street', messages: ['street must be a string'] },
    ]);
    expect(JSON.stringify(response.body)).not.toContain('short-p');
  });

  it('NFR-G20: renders HTTP exceptions as problem details', async () => {
    const response = await request(app.getHttpServer()).get('/samples/conflict');

    expect(response.status).toBe(409);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toEqual({
      type: 'about:blank',
      title: 'Conflict',
      status: 409,
      detail: 'Already exists.',
      instance: '/samples/conflict',
      correlationId: '00000000-0000-4000-8000-000000000001',
    });
  });

  it('NFR-G20: hides the detail of unexpected errors and logs them', async () => {
    const response = await request(app.getHttpServer()).get('/samples/crash');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'An unexpected error occurred.',
      instance: '/samples/crash',
      correlationId: '00000000-0000-4000-8000-000000000001',
    });
    expect(destination.records()).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'request failed',
        err: expect.objectContaining({ message: 'secret internal detail' }) as unknown,
      }),
    );
  });

  it('NFR-G20: hides the detail of 5xx HTTP exceptions', async () => {
    const response = await request(app.getHttpServer()).get('/samples/unavailable');

    expect(response.status).toBe(503);
    expect(response.body.detail).toBe('An unexpected error occurred.');
    expect(JSON.stringify(response.body)).not.toContain('db-internal');
  });

  it('NFR-G20: shows the detail and headers of a problem exception, even for a 5xx status', async () => {
    const response = await request(app.getHttpServer()).get('/samples/upstream-down');

    expect(response.status).toBe(503);
    expect(response.headers['retry-after']).toBe('30');
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toEqual({
      type: 'about:blank',
      title: 'Service Unavailable',
      status: 503,
      detail: 'The purchases service is unavailable.',
      instance: '/samples/upstream-down',
      correlationId: '00000000-0000-4000-8000-000000000001',
    });
    expect(destination.records()).toContainEqual(
      expect.objectContaining({
        level: 'warn',
        message: 'request rejected',
        status: 503,
        path: '/samples/upstream-down',
      }),
    );
    expect(destination.records().filter((record) => record['level'] === 'error')).toEqual([]);
  });

  it('NFR-G20: renders a 4xx problem exception with its headers and without a warning', async () => {
    const response = await request(app.getHttpServer()).get('/samples/too-many');

    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBe('7');
    expect(response.body).toMatchObject({
      title: 'Too Many Requests',
      detail: 'Too many requests.',
    });
    expect(
      destination.records().filter((record) => record['message'] === 'request rejected'),
    ).toEqual([]);
  });

  it('NFR-G20: does not log client errors as failures', async () => {
    await request(app.getHttpServer()).get('/samples/conflict');

    expect(destination.records().filter((record) => record['level'] === 'error')).toEqual([]);
  });

  it('NFR-G20: applies the service error mapper before rendering', async () => {
    const response = await request(app.getHttpServer()).get('/samples/mapped');

    expect(response.status).toBe(404);
    expect(response.body.detail).toBe('Mapped to 404.');
  });

  it('NFR-G20: joins message lists and omits a missing detail', async () => {
    const list = await request(app.getHttpServer()).get('/samples/message-list');
    const none = await request(app.getHttpServer()).get('/samples/no-message');

    expect(list.body.detail).toBe('first; second');
    expect(none.body).not.toHaveProperty('detail');
    expect(none.body.title).toBe('Conflict');
  });

  it('NFR-G20: renders unknown routes and malformed JSON as problem details', async () => {
    const notFound = await request(app.getHttpServer()).get('/nowhere');
    const malformed = await request(app.getHttpServer())
      .post('/samples')
      .set('content-type', 'application/json')
      .send('{"email":');

    expect(notFound.status).toBe(404);
    expect(notFound.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(notFound.body).toMatchObject({ title: 'Not Found', status: 404, instance: '/nowhere' });
    expect(malformed.status).toBe(400);
    expect(malformed.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(malformed.body).toMatchObject({ title: 'Bad Request', status: 400 });
  });

  it('NFR-G15: propagates a well-formed X-Correlation-Id to the handler, response and logs', async () => {
    const response = await request(app.getHttpServer())
      .post('/samples')
      .set('X-Correlation-Id', 'client-id_1.0')
      .send(validBody);

    expect(response.headers['x-correlation-id']).toBe('client-id_1.0');
    expect(response.body.correlationId).toBe('client-id_1.0');
    expect(destination.records()).toContainEqual(
      expect.objectContaining({
        message: 'request completed',
        correlationId: 'client-id_1.0',
        method: 'POST',
        path: '/samples',
        status: 201,
        durationMs: expect.any(Number) as unknown,
      }),
    );
  });

  it.each([
    ['an empty value', ''],
    ['characters outside the allowed set', 'bad id\nInjected: header'],
    ['more than 128 characters', 'a'.repeat(129)],
  ])('NFR-G15: replaces a correlation id with %s by a generated one', async (_case, value) => {
    const response = await request(app.getHttpServer())
      .post('/samples')
      .set('X-Correlation-Id', value.replace('\n', ''))
      .send(validBody);

    expect(response.headers['x-correlation-id']).toBe('00000000-0000-4000-8000-000000000001');
  });

  it('NFR-G15: keeps a correlation id of exactly 128 characters', async () => {
    const value = 'a'.repeat(128);
    const response = await request(app.getHttpServer())
      .post('/samples')
      .set('X-Correlation-Id', value)
      .send(validBody);

    expect(response.headers['x-correlation-id']).toBe(value);
  });

  it('NFR-G13: logs the request body only at debug level, with secrets redacted', async () => {
    const debugDestination = new MemoryDestination();
    const moduleRef = await Test.createTestingModule({ imports: [SampleModule] }).compile();
    const debugApp = moduleRef.createNestApplication({ logger: false });
    configureHttpApp(debugApp, {
      logger: createLogger({ service: 'sample', level: 'debug', destination: debugDestination }),
      idGenerator: new SequentialIdGenerator(),
    });
    await debugApp.init();
    try {
      await request(debugApp.getHttpServer()).post('/samples').send(validBody);
      await request(app.getHttpServer()).post('/samples').send(validBody);
    } finally {
      await debugApp.close();
    }

    const debugLine = debugDestination.records().find((r) => r['message'] === 'request completed');
    expect(debugLine?.['body']).toEqual({ ...validBody, password: '[REDACTED]' });
    expect(debugDestination.text()).not.toContain(validBody.password);
    const infoLine = destination.records().find((r) => r['message'] === 'request completed');
    expect(infoLine).toBeDefined();
    expect(infoLine).not.toHaveProperty('body');
  });

  it('NFR-G13: leaves the query string out of the access log', async () => {
    await request(app.getHttpServer()).get('/samples/conflict?token=query-secret');

    expect(destination.text()).not.toContain('query-secret');
    expect(destination.records()).toContainEqual(
      expect.objectContaining({ message: 'request completed', path: '/samples/conflict' }),
    );
  });

  it('NFR-G21: generates the OpenAPI document from the controllers and DTOs', async () => {
    const served = await request(app.getHttpServer()).get('/docs/json');

    expect(served.status).toBe(200);
    expect(served.body).toEqual(JSON.parse(JSON.stringify(document)));
    expect(document.info).toMatchObject({ title: 'Sample', version: '1.0.0' });
    expect(Object.keys(document.paths)).toContain('/samples');
    expect(document.components?.schemas?.['SignUpDto']).toMatchObject({
      required: ['email', 'password', 'address'],
    });
    expect(document.components?.securitySchemes).toHaveProperty('bearer');
  });
});
