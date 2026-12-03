import { setTimeout as delay } from 'node:timers/promises';
import { CircuitBreaker, type CircuitBreakerSettings, type Clock } from '@mall/kernel';
import { z } from 'zod';
import type { InvoiceValidatorPort } from '../../application/ports';
import { Cnpj } from '../../domain/cnpj';
import type { InvoiceKey } from '../../domain/invoice-key';
import { Money } from '../../domain/money';
import type { InvoiceLookup, SefazInvoice } from '../../domain/validation-policy';

export interface HttpFakeSefazSettings {
  baseUrl: string;
  timeoutMs: number;
  /** Requests per lookup, the first one included (NFR-PU02). */
  attempts: number;
  backoffBaseMs: number;
  circuitBreaker: CircuitBreakerSettings;
  /** Sent with every request; tests force `x-fake-scenario` with it. */
  headers?: Readonly<Record<string, string>>;
}

export const DEFAULT_SEFAZ_SETTINGS = {
  timeoutMs: 3_000,
  attempts: 3,
  backoffBaseMs: 200,
  circuitBreaker: { failureThreshold: 5, openDurationMs: 30_000 },
} as const;

const invoiceSchema = z.object({
  cnpj: z.string(),
  issuedAt: z.iso.datetime({ offset: true }),
  totalAmount: z.string(),
  cpf: z
    .string()
    .regex(/^\d{11}$/)
    .nullable(),
});

type Attempt = { final: InvoiceLookup } | { retry: boolean };

export class HttpFakeSefazValidator implements InvoiceValidatorPort {
  private readonly breaker: CircuitBreaker;

  constructor(
    private readonly settings: HttpFakeSefazSettings,
    clock: Clock,
    private readonly random: () => number = Math.random,
  ) {
    this.breaker = new CircuitBreaker(settings.circuitBreaker, clock);
  }

  async lookup(key: InvoiceKey): Promise<InvoiceLookup> {
    if (!this.breaker.acquire().allowed) {
      return { status: 'unavailable' };
    }
    for (let attempt = 1; attempt <= this.settings.attempts; attempt += 1) {
      const result = await this.request(key);
      if ('final' in result) {
        this.breaker.recordSuccess();
        return result.final;
      }
      if (!result.retry || attempt === this.settings.attempts) {
        break;
      }
      await delay(this.backoff(attempt));
    }
    this.breaker.recordFailure();
    return { status: 'unavailable' };
  }

  private async request(key: InvoiceKey): Promise<Attempt> {
    let response: Response;
    try {
      response = await fetch(`${this.settings.baseUrl}/nfce/${key.value}`, {
        headers: { accept: 'application/json', ...this.settings.headers },
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
    } catch {
      return { retry: true };
    }

    if (response.status === 200) {
      const invoice = toInvoice(await response.json().catch(() => undefined));
      return invoice === undefined ? { retry: false } : { final: { status: 'found', invoice } };
    }
    await response.body?.cancel();
    if (response.status === 404) {
      return { final: { status: 'not-found' } };
    }
    return { retry: response.status >= 500 };
  }

  /** Exponential with equal jitter: half of the step fixed, half random. */
  private backoff(attempt: number): number {
    const step = this.settings.backoffBaseMs * 2 ** (attempt - 1);
    return step / 2 + this.random() * (step / 2);
  }
}

function toInvoice(body: unknown): SefazInvoice | undefined {
  const parsed = invoiceSchema.safeParse(body);
  if (!parsed.success) {
    return undefined;
  }
  try {
    return {
      cnpj: Cnpj.create(parsed.data.cnpj),
      issuedAt: new Date(parsed.data.issuedAt),
      total: Money.fromDecimal(parsed.data.totalAmount),
      buyerCpf: parsed.data.cpf,
    };
  } catch {
    return undefined;
  }
}
