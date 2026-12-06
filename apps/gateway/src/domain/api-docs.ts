import { API_PREFIX, JWKS_PATH, resolveRoute, type ServiceName } from './routes';

/** The parts of an OpenAPI 3 document the merge reads or writes; the rest is kept as it is. */
export interface ApiDocument {
  openapi?: string;
  info?: Record<string, unknown>;
  paths?: Record<string, Record<string, unknown>>;
  components?: {
    schemas?: Record<string, unknown>;
    securitySchemes?: Record<string, unknown>;
    [section: string]: unknown;
  };
  tags?: { name: string; [field: string]: unknown }[];
  [field: string]: unknown;
}

export interface ServiceDocument {
  service: ServiceName;
  document: ApiDocument;
}

export const UNAVAILABLE_SERVICES_FIELD = 'x-unavailable-services';

const SCHEMA_REF_PREFIX = '#/components/schemas/';

/**
 * The path the gateway serves a service's path at, or undefined when the gateway does not route it
 * to that service (an internal route never appears in the public documentation).
 */
export function gatewayPathOf(service: ServiceName, path: string): string | undefined {
  const gatewayPath = path === JWKS_PATH ? path : `${API_PREFIX}${path}`;
  return resolveRoute('GET', gatewayPath)?.service === service ? gatewayPath : undefined;
}

/** A schema name unique across the services: the same DTO name in two of them never collides. */
export function schemaNameOf(service: ServiceName, name: string): string {
  return `${service}.${name}`;
}

/**
 * FR-GW07. One document for the whole API as a client sees it through the gateway: each service's
 * paths under the gateway prefix, its schemas and operation ids namespaced by service, and the
 * services that could not be read listed under `x-unavailable-services`.
 */
export function mergeApiDocuments(
  gateway: ApiDocument,
  services: readonly ServiceDocument[],
  unavailable: readonly ServiceName[],
): ApiDocument {
  const paths: Record<string, Record<string, unknown>> = { ...gateway.paths };
  const schemas: Record<string, unknown> = { ...gateway.components?.schemas };
  const securitySchemes: Record<string, unknown> = { ...gateway.components?.securitySchemes };
  const tags = new Map((gateway.tags ?? []).map((tag) => [tag.name, tag]));

  for (const { service, document } of services) {
    const renames = new Map(
      Object.keys(document.components?.schemas ?? {}).map((name) => [
        name,
        schemaNameOf(service, name),
      ]),
    );
    const rewrite = (value: unknown) => rewriteRefs(value, renames);

    for (const [path, operations] of Object.entries(document.paths ?? {})) {
      const gatewayPath = gatewayPathOf(service, path);
      if (gatewayPath !== undefined) {
        paths[gatewayPath] = namespaceOperations(service, rewrite(operations) as typeof operations);
      }
    }
    for (const [name, schema] of Object.entries(document.components?.schemas ?? {})) {
      schemas[schemaNameOf(service, name)] = rewrite(schema);
    }
    Object.assign(securitySchemes, document.components?.securitySchemes);
    for (const tag of document.tags ?? []) {
      if (!tags.has(tag.name)) {
        tags.set(tag.name, tag);
      }
    }
  }

  return {
    ...gateway,
    paths,
    components: { ...gateway.components, schemas, securitySchemes },
    tags: [...tags.values()],
    ...(unavailable.length === 0 ? {} : { [UNAVAILABLE_SERVICES_FIELD]: [...unavailable] }),
  };
}

function namespaceOperations(
  service: ServiceName,
  operations: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(operations).map(([method, operation]) => {
      const operationId =
        typeof operation === 'object' && operation !== null
          ? (operation as { operationId?: unknown }).operationId
          : undefined;
      return [
        method,
        typeof operationId === 'string'
          ? { ...(operation as object), operationId: `${service}.${operationId}` }
          : operation,
      ];
    }),
  );
}

function rewriteRefs(value: unknown, renames: ReadonlyMap<string, string>): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => rewriteRefs(item, renames));
  }
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => {
      if (key === '$ref' && typeof field === 'string' && field.startsWith(SCHEMA_REF_PREFIX)) {
        const name = field.slice(SCHEMA_REF_PREFIX.length);
        return [key, `${SCHEMA_REF_PREFIX}${renames.get(name) ?? name}`];
      }
      return [key, rewriteRefs(field, renames)];
    }),
  );
}
