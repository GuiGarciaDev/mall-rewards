import { setTimeout as delay } from 'node:timers/promises';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { cnpjOf, isValidAccessKey } from '../domain/access-key';
import { type BehaviorSettings, decideBehavior, isScenario } from '../domain/behavior';
import type { FakeInvoice } from '../domain/invoice';
import type { InvoiceRegistry } from '../domain/invoice-registry';

export interface FakeSefazDependencies {
  behavior: BehaviorSettings;
  registry: InvoiceRegistry;
  random: () => number;
}

const registrationSchema = z.strictObject({
  accessKey: z.string().refine(isValidAccessKey, 'must be 44 digits with a valid check digit'),
  issuedAt: z.iso.datetime({ offset: true }),
  totalAmount: z.string().regex(/^\d{1,13}(\.\d{1,2})?$/, 'must be a decimal such as 12.34'),
  cpf: z
    .string()
    .regex(/^\d{11}$/, 'must have 11 digits')
    .nullable()
    .default(null),
  scenario: z.string().min(1).max(64).default('registered-at-runtime'),
});

function problem(response: Response, status: number, title: string, detail?: string): void {
  response
    .status(status)
    .type('application/problem+json')
    .json({ type: 'about:blank', title, status, ...(detail === undefined ? {} : { detail }) });
}

function toResponse(invoice: FakeInvoice) {
  return {
    accessKey: invoice.accessKey,
    cnpj: invoice.cnpj,
    issuedAt: invoice.issuedAt.toISOString(),
    totalAmount: invoice.totalAmount,
    cpf: invoice.cpf,
  };
}

/** Resolves false when the client went away first, so nothing waits on a closed connection. */
async function wait(response: Response, milliseconds: number): Promise<boolean> {
  if (milliseconds === 0) {
    return true;
  }
  const closed = new AbortController();
  const abort = () => {
    closed.abort();
  };
  response.once('close', abort);
  try {
    await delay(milliseconds, undefined, { signal: closed.signal });
    return true;
  } catch {
    return false;
  } finally {
    response.off('close', abort);
  }
}

export function createFakeSefazApp({ behavior, registry, random }: FakeSefazDependencies): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '10kb' }));

  app.get(['/health/live', '/health/ready'], (_request, response) => {
    response.json({ status: 'ok' });
  });

  app.get('/nfce/:accessKey', async (request: Request<{ accessKey: string }>, response) => {
    registry.countLookup();
    const header = request.get('x-fake-scenario');
    if (header !== undefined && !isScenario(header)) {
      problem(response, 400, 'Unknown scenario', 'x-fake-scenario: timeout | error | slow');
      return;
    }
    const { accessKey } = request.params;
    if (!/^\d{44}$/.test(accessKey)) {
      problem(response, 400, 'Malformed access key');
      return;
    }

    const decided = decideBehavior(header, behavior, random);
    if (!(await wait(response, decided.delayMs))) {
      return;
    }
    if (decided.kind === 'hang') {
      response.socket?.destroy();
      return;
    }
    if (decided.kind === 'error') {
      problem(response, 500, 'SEFAZ failure');
      return;
    }
    const invoice = registry.find(accessKey);
    if (invoice === undefined) {
      problem(response, 404, 'Invoice not found');
      return;
    }
    response.json(toResponse(invoice));
  });

  app.get('/_admin/invoices', (_request, response) => {
    response.json(
      registry.list().map((invoice) => ({ ...toResponse(invoice), scenario: invoice.scenario })),
    );
  });

  app.post('/_admin/invoices', (request, response) => {
    const parsed = registrationSchema.safeParse(request.body);
    if (!parsed.success) {
      problem(response, 400, 'Invalid invoice', z.prettifyError(parsed.error));
      return;
    }
    const invoice: FakeInvoice = {
      ...parsed.data,
      cnpj: cnpjOf(parsed.data.accessKey),
      issuedAt: new Date(parsed.data.issuedAt),
    };
    if (!registry.register(invoice)) {
      problem(response, 409, 'Invoice already registered');
      return;
    }
    response.status(201).json({ ...toResponse(invoice), scenario: invoice.scenario });
  });

  app.get('/_admin/stats', (_request, response) => {
    response.json({ nfceRequests: registry.lookupCount });
  });

  app.post('/_admin/reset', (_request, response) => {
    registry.reset();
    response.status(204).end();
  });

  app.use((_request: Request, response: Response) => {
    problem(response, 404, 'Not found');
  });

  // Express recognises an error handler by its four parameters.
  app.use((error: unknown, _request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }
    const status =
      typeof error === 'object' && error !== null && 'status' in error && error.status === 400
        ? 400
        : 500;
    problem(response, status, status === 400 ? 'Malformed request body' : 'Internal error');
  });

  return app;
}
