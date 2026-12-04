import { type ChannelModel, connect } from 'amqplib';
import { type BackoffSettings, backoffDelay } from './backoff';
import type { MessagingLogger } from './logger';

export interface ConnectionSettings {
  url: string;
  /** Detects a broker that stopped answering, such as a paused container. */
  heartbeatSeconds?: number;
  connectTimeoutMs?: number;
  reconnect?: BackoffSettings;
}

export type ConnectListener = (model: ChannelModel) => Promise<void>;

const DEFAULT_HEARTBEAT_SECONDS = 5;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_RECONNECT: BackoffSettings = { baseMs: 200, maxMs: 5_000 };

/**
 * One AMQP connection that reconnects on its own. Everything that lives on a connection (topology,
 * channels, consumers) registers a listener, which runs again on every reconnection, in the order
 * the listeners were registered.
 *
 * `start` returns after the first attempt whether or not it succeeded, so a service starts while the
 * broker is down: the outbox keeps the messages, and the consumers start once it is back.
 */
export class AmqpConnection {
  private model: ChannelModel | undefined;
  private readonly listeners: ConnectListener[] = [];
  private attempt = 0;
  private timer: NodeJS.Timeout | undefined;
  private closing = false;

  constructor(
    private readonly settings: ConnectionSettings,
    private readonly logger: MessagingLogger,
    private readonly random: () => number = Math.random,
  ) {}

  get connected(): boolean {
    return this.model !== undefined;
  }

  onConnect(listener: ConnectListener): void {
    this.listeners.push(listener);
  }

  async start(): Promise<void> {
    await this.connect();
  }

  /** Drops the connection and reconnects, for a channel that closed on its own. */
  recycle(model: ChannelModel): void {
    if (this.model === model && !this.closing) {
      void model.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    clearTimeout(this.timer);
    const model = this.model;
    this.model = undefined;
    await model?.close().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    if (this.closing) {
      return;
    }
    let model: ChannelModel | undefined;
    try {
      model = await connect(this.url(), {
        timeout: this.settings.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      });
      const current = model;
      current.on('error', (error: unknown) => {
        this.logger.warn({ err: error }, 'broker connection error');
      });
      current.on('close', () => {
        if (this.model === current) {
          this.model = undefined;
          this.logger.warn({}, 'broker connection lost, reconnecting');
          this.scheduleReconnect();
        }
      });
      this.model = current;
      for (const listener of this.listeners) {
        await listener(current);
      }
      this.attempt = 0;
      this.logger.info({}, 'connected to the broker');
    } catch (error) {
      this.logger.warn({ err: error }, 'broker connection failed');
      if (model !== undefined && this.model === model) {
        this.model = undefined;
        await model.close().catch(() => undefined);
      }
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.closing || this.timer !== undefined) {
      return;
    }
    this.attempt += 1;
    const delayMs = backoffDelay(
      this.attempt,
      this.settings.reconnect ?? DEFAULT_RECONNECT,
      this.random,
    );
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.connect();
    }, delayMs);
    this.timer.unref();
  }

  private url(): string {
    const url = new URL(this.settings.url);
    if (!url.searchParams.has('heartbeat')) {
      url.searchParams.set(
        'heartbeat',
        String(this.settings.heartbeatSeconds ?? DEFAULT_HEARTBEAT_SECONDS),
      );
    }
    return url.toString();
  }
}
