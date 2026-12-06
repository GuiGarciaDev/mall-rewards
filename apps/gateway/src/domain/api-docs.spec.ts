import {
  type ApiDocument,
  gatewayPathOf,
  mergeApiDocuments,
  schemaNameOf,
  UNAVAILABLE_SERVICES_FIELD,
} from './api-docs';

const gateway: ApiDocument = {
  openapi: '3.0.0',
  info: { title: 'Mall Rewards — API', version: '1.0.0' },
  paths: { '/api/me/home': { get: { operationId: 'HomeController_home', tags: ['bff'] } } },
  components: {
    schemas: { HomeResponse: { type: 'object' } },
    securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
  },
  tags: [{ name: 'bff' }],
};

const purchases: ApiDocument = {
  openapi: '3.0.0',
  info: { title: 'Purchases', version: '1.0.0' },
  paths: {
    '/purchases': {
      post: {
        operationId: 'PurchasesController_submit',
        tags: ['purchases'],
        requestBody: {
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/SubmitPurchaseRequest' } },
          },
        },
        responses: {
          '202': {
            content: {
              'application/json': { schema: { $ref: '#/components/schemas/PurchaseResponse' } },
            },
          },
        },
      },
    },
    '/purchases/{id}': { get: { operationId: 'PurchasesController_detail' } },
  },
  components: {
    schemas: {
      SubmitPurchaseRequest: { type: 'object' },
      PurchaseResponse: {
        type: 'object',
        properties: { review: { $ref: '#/components/schemas/ReviewResponse' } },
      },
      ReviewResponse: { type: 'object' },
      PageQuery: { type: 'object', properties: { page: { type: 'integer' } } },
    },
    securitySchemes: {
      bearer: { type: 'http', scheme: 'bearer' },
      apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
    },
  },
  tags: [{ name: 'purchases' }],
};

const rewards: ApiDocument = {
  paths: {
    '/rewards/catalog': {
      get: {
        operationId: 'CatalogController_list',
        tags: ['catalog'],
        parameters: [{ schema: { $ref: '#/components/schemas/PageQuery' } }],
      },
    },
  },
  components: { schemas: { PageQuery: { type: 'object', description: 'the rewards one' } } },
  tags: [{ name: 'catalog' }, { name: 'purchases', description: 'a duplicate tag name' }],
};

const identity: ApiDocument = {
  paths: {
    '/auth/login': { post: { operationId: 'AuthController_login' } },
    '/.well-known/jwks.json': { get: { operationId: 'KeysController_jwks' } },
    '/internal/users': { get: { operationId: 'Internal_users' } },
  },
};

const pathsOf = (document: ApiDocument) => document.paths ?? {};

describe('gatewayPathOf', () => {
  it.each([
    ['purchases', '/purchases', '/api/purchases'],
    ['purchases', '/purchases/{id}', '/api/purchases/{id}'],
    ['identity', '/auth/login', '/api/auth/login'],
    ['identity', '/.well-known/jwks.json', '/.well-known/jwks.json'],
    ['rewards', '/rewards/admin/rewards', '/api/rewards/admin/rewards'],
  ] as const)('FR-GW07: %s serves %s at %s', (service, path, expected) => {
    expect(gatewayPathOf(service, path)).toBe(expected);
  });

  it.each([
    ['identity', '/internal/users'],
    ['identity', '/purchases'],
    ['wallet', '/rewards/catalog'],
    ['purchases', '/purchasesx'],
  ] as const)('FR-GW07: %s path %s is not routed to it by the gateway', (service, path) => {
    expect(gatewayPathOf(service, path)).toBeUndefined();
  });
});

describe('mergeApiDocuments', () => {
  // Merged inside each test, never while the tests are collected: Stryker activates a mutant only
  // once a test starts, so a merge done earlier would run unmutated.
  const merge = () =>
    mergeApiDocuments(
      gateway,
      [
        { service: 'purchases', document: purchases },
        { service: 'rewards', document: rewards },
        { service: 'identity', document: identity },
      ],
      [],
    );

  it('FR-GW07: lists every path as the gateway serves it, its own first', () => {
    const merged = merge();

    expect(Object.keys(pathsOf(merged))).toEqual([
      '/api/me/home',
      '/api/purchases',
      '/api/purchases/{id}',
      '/api/rewards/catalog',
      '/api/auth/login',
      '/.well-known/jwks.json',
    ]);
  });

  it('FR-GW07: namespaces schemas by service, so the same DTO name never collides', () => {
    const merged = merge();

    expect(merged.components?.schemas).toEqual({
      HomeResponse: { type: 'object' },
      'purchases.SubmitPurchaseRequest': { type: 'object' },
      'purchases.PurchaseResponse': {
        type: 'object',
        properties: { review: { $ref: '#/components/schemas/purchases.ReviewResponse' } },
      },
      'purchases.ReviewResponse': { type: 'object' },
      'purchases.PageQuery': { type: 'object', properties: { page: { type: 'integer' } } },
      'rewards.PageQuery': { type: 'object', description: 'the rewards one' },
    });
  });

  it('FR-GW07: points every reference of a service at its own namespaced schema', () => {
    const merged = merge();

    const submit = merged.paths?.['/api/purchases']?.['post'];
    const catalog = merged.paths?.['/api/rewards/catalog']?.['get'];

    expect(submit).toMatchObject({
      requestBody: {
        content: {
          'application/json': {
            schema: { $ref: '#/components/schemas/purchases.SubmitPurchaseRequest' },
          },
        },
      },
      responses: {
        '202': {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/purchases.PurchaseResponse' },
            },
          },
        },
      },
    });
    expect(catalog).toMatchObject({
      parameters: [{ schema: { $ref: '#/components/schemas/rewards.PageQuery' } }],
    });
  });

  it('FR-GW07: prefixes operation ids with the service and leaves the gateway ones alone', () => {
    const merged = merge();

    expect(
      Object.values(pathsOf(merged)).flatMap((operations) =>
        Object.values(operations).map(
          (operation) => (operation as { operationId?: string }).operationId,
        ),
      ),
    ).toEqual([
      'HomeController_home',
      'purchases.PurchasesController_submit',
      'purchases.PurchasesController_detail',
      'rewards.CatalogController_list',
      'identity.AuthController_login',
      'identity.KeysController_jwks',
    ]);
  });

  it('FR-GW07: keeps the gateway information and one copy of each tag and security scheme', () => {
    const merged = merge();

    expect(merged).toMatchObject({
      openapi: '3.0.0',
      info: { title: 'Mall Rewards — API', version: '1.0.0' },
      components: {
        securitySchemes: {
          bearer: { type: 'http', scheme: 'bearer' },
          apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key' },
        },
      },
    });
    expect(merged.tags).toEqual([{ name: 'bff' }, { name: 'purchases' }, { name: 'catalog' }]);
    expect(merged).not.toHaveProperty(UNAVAILABLE_SERVICES_FIELD);
  });

  it('FR-GW07: lists the services that could not be read', () => {
    expect(
      mergeApiDocuments(
        gateway,
        [{ service: 'purchases', document: purchases }],
        ['wallet', 'rewards'],
      )[UNAVAILABLE_SERVICES_FIELD],
    ).toEqual(['wallet', 'rewards']);
  });

  it('FR-GW07: leaves references outside the schemas, unknown schema names and other fields as they are', () => {
    const document: ApiDocument = {
      components: { schemas: { Balance: { type: 'object' } } },
      paths: {
        '/wallet/me': {
          description: null,
          get: {
            responses: {
              '200': { $ref: '#/components/responses/Ok' },
              '404': { schema: { $ref: '#/components/schemas/Missing' } },
              '409': { $ref: 409 },
            },
            summary: '#/components/schemas/Balance',
            deprecated: false,
            servers: null,
          },
        },
      },
    };

    expect(
      mergeApiDocuments({}, [{ service: 'wallet', document }], []).paths?.['/api/wallet/me'],
    ).toEqual({
      description: null,
      get: {
        responses: {
          '200': { $ref: '#/components/responses/Ok' },
          '404': { schema: { $ref: '#/components/schemas/Missing' } },
          '409': { $ref: 409 },
        },
        summary: '#/components/schemas/Balance',
        deprecated: false,
        servers: null,
      },
    });
  });

  it('FR-GW07: a document without paths, schemas or tags adds nothing', () => {
    expect(mergeApiDocuments({}, [{ service: 'wallet', document: {} }], [])).toEqual({
      paths: {},
      components: { schemas: {}, securitySchemes: {} },
      tags: [],
    });
  });

  it('FR-GW07: names a schema after its service', () => {
    expect(schemaNameOf('wallet', 'BalanceResponse')).toBe('wallet.BalanceResponse');
  });
});
