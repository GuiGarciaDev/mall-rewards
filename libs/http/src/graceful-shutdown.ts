/** Under Docker's 10 s between SIGTERM and SIGKILL (NFR-G19), so the process exits on its own. */
export const SHUTDOWN_DEADLINE_MS = 9_000;

export const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

export type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number];

export interface ShutdownProcess {
  once(signal: ShutdownSignal, listener: () => void): unknown;
  exit(code: number): void;
}

export interface ShutdownLog {
  info(context: Record<string, unknown>, message: string): void;
  error(context: Record<string, unknown>, message: string): void;
}

export interface Closable {
  close(): Promise<void>;
}

export interface GracefulShutdownOptions {
  logger: ShutdownLog;
  /** Runs once the application is closed, such as flushing the buffered spans. */
  afterClose?: () => Promise<void>;
  deadlineMs?: number;
  process?: ShutdownProcess;
  setTimer?: (callback: () => void, ms: number) => unknown;
}

/**
 * NFR-G19. On the first SIGTERM or SIGINT the application closes: the server stops accepting
 * connections, the requests in flight finish, then the consumers, relays and connections stop.
 * Whatever is still running at the deadline is abandoned with exit code 1.
 */
export function installGracefulShutdown(app: Closable, options: GracefulShutdownOptions): void {
  const target = options.process ?? process;
  const deadlineMs = options.deadlineMs ?? SHUTDOWN_DEADLINE_MS;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  let started = false;

  const shutdown = async (signal: ShutdownSignal): Promise<void> => {
    if (started) {
      return;
    }
    started = true;
    options.logger.info({ signal, deadlineMs }, 'shutting down');
    let finished = false;
    setTimer(() => {
      if (!finished) {
        options.logger.error({ deadlineMs }, 'shutdown deadline exceeded, exiting');
        target.exit(1);
      }
    }, deadlineMs);
    try {
      await app.close();
      await options.afterClose?.();
      finished = true;
      options.logger.info({}, 'shut down');
      target.exit(0);
    } catch (error) {
      finished = true;
      options.logger.error({ err: error }, 'shutdown failed');
      target.exit(1);
    }
  };

  for (const signal of SHUTDOWN_SIGNALS) {
    target.once(signal, () => void shutdown(signal));
  }
}
