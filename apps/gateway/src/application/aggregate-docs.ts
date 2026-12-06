import type { Clock } from '@mall/kernel';
import { type ApiDocument, mergeApiDocuments, type ServiceDocument } from '../domain/api-docs';
import type { ServiceName } from '../domain/routes';
import type { WarningLog } from './ports';
import type { UpstreamCalls } from './upstream-calls';

/** Where every service serves its own OpenAPI document (NFR-G21). */
export const SERVICE_DOCS_PATH = '/docs/json';

export interface DocsSettings {
  services: readonly ServiceName[];
  timeoutMs: number;
  /** How long a complete document is reused; an incomplete one is always built again. */
  cacheMs: number;
}

/** FR-GW07: the aggregated documentation, read from the services when it is asked for. */
export class AggregateDocs {
  private cached: { document: ApiDocument; builtAt: number } | undefined;

  constructor(
    private readonly calls: UpstreamCalls,
    private readonly settings: DocsSettings,
    private readonly clock: Clock,
    private readonly log: WarningLog,
  ) {}

  async execute(gateway: ApiDocument): Promise<ApiDocument> {
    const now = this.clock.now().getTime();
    if (this.cached !== undefined && now - this.cached.builtAt < this.settings.cacheMs) {
      return this.cached.document;
    }
    const results = await Promise.all(
      this.settings.services.map(async (service) => ({
        service,
        document: await this.documentOf(service),
      })),
    );
    const read = results.filter(
      (result): result is ServiceDocument => result.document !== undefined,
    );
    const unavailable = results
      .filter((result) => result.document === undefined)
      .map((result) => result.service);
    const document = mergeApiDocuments(gateway, read, unavailable);
    this.cached = unavailable.length === 0 ? { document, builtAt: now } : undefined;
    return document;
  }

  private async documentOf(service: ServiceName): Promise<ApiDocument | undefined> {
    try {
      const response = await this.calls.send(
        service,
        {
          method: 'GET',
          pathAndQuery: SERVICE_DOCS_PATH,
          headers: { accept: 'application/json' },
          body: undefined,
        },
        this.settings.timeoutMs,
      );
      if (response.status !== 200) {
        this.log.warn({ service, status: response.status }, 'service documentation unavailable');
        return undefined;
      }
      const document: unknown = JSON.parse(response.body.toString('utf8'));
      if (typeof document !== 'object' || document === null || Array.isArray(document)) {
        this.log.warn({ service }, 'service documentation unavailable: not a document');
        return undefined;
      }
      return document as ApiDocument;
    } catch (error) {
      this.log.warn({ service, err: error }, 'service documentation unavailable');
      return undefined;
    }
  }
}
