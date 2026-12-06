import {
  Controller,
  type DynamicModule,
  Get,
  HttpCode,
  Inject,
  Module,
  type ModuleMetadata,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Logger } from '@mall/logger';
import type { Response } from 'express';

export interface HealthIndicator {
  readonly name: string;
  /**
   * A non-critical dependency is reported but does not make the service unready: the service keeps
   * working without it, and taking it out of the load balancer would cause the outage it avoids.
   * Defaults to true.
   */
  readonly critical?: boolean;
  check(): Promise<void>;
}

export type HealthStatus = 'up' | 'down';

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'error';
  checks: Record<string, HealthStatus>;
}

export const HEALTH_INDICATORS = Symbol('HEALTH_INDICATORS');
export const HEALTH_LOGGER = Symbol('HEALTH_LOGGER');
export const HEALTH_CHECK_TIMEOUT_MS = Symbol('HEALTH_CHECK_TIMEOUT_MS');

export async function checkReadiness(
  indicators: readonly HealthIndicator[],
  timeoutMs: number,
  onFailure: (name: string, error: unknown) => void,
): Promise<ReadinessReport> {
  const results = await Promise.all(
    indicators.map(async (indicator): Promise<[string, HealthStatus]> => {
      try {
        await withTimeout(indicator.check(), timeoutMs);
        return [indicator.name, 'up'];
      } catch (error) {
        onFailure(indicator.name, error);
        return [indicator.name, 'down'];
      }
    }),
  );

  const isDown = (index: number) => results[index]?.[1] === 'down';
  const criticalDown = indicators.some(
    (indicator, index) => indicator.critical !== false && isDown(index),
  );
  const anyDown = indicators.some((_indicator, index) => isDown(index));

  return {
    status: criticalDown ? 'error' : anyDown ? 'degraded' : 'ok',
    checks: Object.fromEntries(results),
  };
}

async function withTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`health check timed out after ${String(timeoutMs)}ms`));
    }, timeoutMs);
  });
  try {
    await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

@ApiExcludeController()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(HEALTH_INDICATORS) private readonly indicators: HealthIndicator[],
    @Inject(HEALTH_LOGGER) private readonly logger: Logger,
    @Inject(HEALTH_CHECK_TIMEOUT_MS) private readonly timeoutMs: number,
  ) {}

  @Get('live')
  @HttpCode(200)
  live(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response): Promise<ReadinessReport> {
    const report = await checkReadiness(this.indicators, this.timeoutMs, (name, error) => {
      this.logger.warn({ check: name, err: error }, 'readiness check failed');
    });
    response.status(report.status === 'error' ? 503 : 200);
    return report;
  }
}

export interface HealthSettings {
  indicators: HealthIndicator[];
  logger: Logger;
  timeoutMs?: number;
}

export interface HealthModuleOptions {
  imports?: ModuleMetadata['imports'];
  inject?: (string | symbol | (abstract new (...args: never[]) => unknown))[];
  useFactory: (...dependencies: never[]) => HealthSettings;
}

const HEALTH_OPTIONS = Symbol('HEALTH_OPTIONS');

@Module({})
export class HealthModule {
  static register(options: HealthModuleOptions): DynamicModule {
    return {
      module: HealthModule,
      imports: options.imports ?? [],
      controllers: [HealthController],
      providers: [
        { provide: HEALTH_OPTIONS, useFactory: options.useFactory, inject: options.inject ?? [] },
        {
          provide: HEALTH_INDICATORS,
          useFactory: (resolved: HealthSettings) => resolved.indicators,
          inject: [HEALTH_OPTIONS],
        },
        {
          provide: HEALTH_LOGGER,
          useFactory: (resolved: HealthSettings) => resolved.logger,
          inject: [HEALTH_OPTIONS],
        },
        {
          provide: HEALTH_CHECK_TIMEOUT_MS,
          useFactory: (resolved: HealthSettings) => resolved.timeoutMs ?? 2_000,
          inject: [HEALTH_OPTIONS],
        },
      ],
    };
  }
}
