import type { INestApplication } from '@nestjs/common';
import { Controller, Get } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createLogger, MemoryDestination } from '@mall/logger';
import type { AddressInfo } from 'node:net';
import {
  installGracefulShutdown,
  type ShutdownProcess,
  type ShutdownSignal,
} from './graceful-shutdown';

class FakeProcess implements ShutdownProcess {
  readonly listeners = new Map<ShutdownSignal, () => void>();
  readonly exits: number[] = [];
  private exited: (code: number) => void = () => undefined;
  readonly exitedWith = new Promise<number>((resolve) => {
    this.exited = resolve;
  });

  once(signal: ShutdownSignal, listener: () => void): void {
    this.listeners.set(signal, listener);
  }

  exit(code: number): void {
    this.exits.push(code);
    this.exited(code);
  }

  send(signal: ShutdownSignal): void {
    this.listeners.get(signal)?.();
  }
}

class ManualTimers {
  readonly scheduled: { ms: number; callback: () => void }[] = [];

  set = (callback: () => void, ms: number): void => {
    this.scheduled.push({ ms, callback });
  };

  fireAll(): void {
    for (const timer of this.scheduled) {
      timer.callback();
    }
  }
}

function deferred(): {
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
} {
  let resolve: () => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  const promise = new Promise<void>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

function setup(close: () => Promise<void>, afterClose?: () => Promise<void>) {
  const destination = new MemoryDestination();
  const processLike = new FakeProcess();
  const timers = new ManualTimers();
  installGracefulShutdown(
    { close },
    {
      logger: createLogger({ service: 'test', destination }),
      process: processLike,
      setTimer: timers.set,
      deadlineMs: 9_000,
      ...(afterClose === undefined ? {} : { afterClose }),
    },
  );
  return { destination, processLike, timers };
}

describe('installGracefulShutdown', () => {
  it.each(['SIGTERM', 'SIGINT'] as const)(
    'NFR-G19: on %s closes the application, then runs afterClose, then exits 0',
    async (signal) => {
      const steps: string[] = [];
      const { processLike, timers } = setup(
        () => {
          steps.push('close');
          return Promise.resolve();
        },
        () => {
          steps.push('afterClose');
          return Promise.resolve();
        },
      );

      processLike.send(signal);

      await expect(processLike.exitedWith).resolves.toBe(0);
      expect(steps).toEqual(['close', 'afterClose']);
      expect(timers.scheduled.map((timer) => timer.ms)).toEqual([9_000]);
    },
  );

  it('NFR-G19: does not exit before the application has closed', async () => {
    const closing = deferred();
    const { processLike } = setup(() => closing.promise);

    processLike.send('SIGTERM');
    await Promise.resolve();

    expect(processLike.exits).toEqual([]);
    closing.resolve();
    await expect(processLike.exitedWith).resolves.toBe(0);
  });

  it('NFR-G19: exits 1 at the deadline when the application is still closing', async () => {
    const { processLike, timers, destination } = setup(() => new Promise<void>(() => undefined));

    processLike.send('SIGTERM');
    timers.fireAll();

    await expect(processLike.exitedWith).resolves.toBe(1);
    expect(destination.records()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          message: 'shutdown deadline exceeded, exiting',
          deadlineMs: 9_000,
        }),
      ]),
    );
  });

  it('NFR-G19: the deadline does nothing once the application closed in time', async () => {
    const { processLike, timers } = setup(() => Promise.resolve());

    processLike.send('SIGTERM');
    await processLike.exitedWith;
    timers.fireAll();

    expect(processLike.exits).toEqual([0]);
  });

  it('NFR-G19: exits 1 and logs the error when closing fails, and the deadline adds nothing', async () => {
    const { processLike, timers, destination } = setup(() =>
      Promise.reject(new Error('stuck relay')),
    );

    processLike.send('SIGTERM');

    await expect(processLike.exitedWith).resolves.toBe(1);
    timers.fireAll();
    expect(processLike.exits).toEqual([1]);
    expect(destination.records()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          message: 'shutdown failed',
          err: expect.objectContaining({ message: 'stuck relay' }) as unknown,
        }),
      ]),
    );
  });

  it('NFR-G19: a second signal while shutting down closes the application only once', async () => {
    let closes = 0;
    const closing = deferred();
    const { processLike, timers } = setup(() => {
      closes += 1;
      return closing.promise;
    });

    processLike.send('SIGTERM');
    processLike.send('SIGINT');
    closing.resolve();

    await expect(processLike.exitedWith).resolves.toBe(0);
    expect(closes).toBe(1);
    expect(timers.scheduled).toHaveLength(1);
  });

  it('NFR-G19: logs the signal and the deadline when it starts', async () => {
    const { processLike, destination } = setup(() => Promise.resolve());

    processLike.send('SIGTERM');
    await processLike.exitedWith;

    expect(destination.records()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ message: 'shutting down', signal: 'SIGTERM', deadlineMs: 9_000 }),
        expect.objectContaining({ message: 'shut down' }),
      ]),
    );
  });
});

describe('installGracefulShutdown with a Nest application', () => {
  const RELEASE = deferred();
  const ARRIVED = deferred();

  @Controller('slow')
  class SlowController {
    @Get()
    async slow(): Promise<{ done: true }> {
      ARRIVED.resolve();
      await RELEASE.promise;
      return { done: true };
    }
  }

  let app: INestApplication;

  afterEach(async () => {
    RELEASE.resolve();
    await app.close().catch(() => undefined);
  });

  it('NFR-G19: a request in flight at SIGTERM completes before the process exits', async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [SlowController] }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.listen(0, '127.0.0.1');
    const { port } = app.getHttpServer().address() as AddressInfo;
    const processLike = new FakeProcess();
    installGracefulShutdown(app, {
      logger: createLogger({ service: 'test', level: 'silent' }),
      process: processLike,
      setTimer: (callback, ms) => setTimeout(callback, ms).unref(),
    });

    const response = fetch(`http://127.0.0.1:${String(port)}/slow`);
    await ARRIVED.promise;
    processLike.send('SIGTERM');
    await new Promise((resolve) => setImmediate(resolve));

    expect(processLike.exits).toEqual([]);
    await expect(fetch(`http://127.0.0.1:${String(port)}/slow`)).rejects.toThrow();
    RELEASE.resolve();
    const answered = await response;
    expect({ status: answered.status, body: await answered.json() }).toEqual({
      status: 200,
      body: { done: true },
    });
    await expect(processLike.exitedWith).resolves.toBe(0);
  });
});
