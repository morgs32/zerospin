import { describe, expect, it } from '@effect/vitest';
import { RoutePattern } from '@remix-run/route-pattern';
import type { ISessionModelRow } from '@zerospin/browser/ISessionModelRow';
import { makeMockAggregateSession } from '@zerospin/browser/makeMockAggregateSession';
import { makeMockServiceSession } from '@zerospin/browser/makeMockServiceSession';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeActorContractReadDb } from '@zerospin/core/contracts/make/makeActorContractReadDb';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import {
  makeContractReadDb,
  scopeContractReadDb,
} from '@zerospin/core/contracts/make/makeContractReadDb';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { operationCodecs } from '@zerospin/core/contracts/operationCodecs';
import { prepareCommandOperation } from '@zerospin/core/contracts/prepareCommandOperation';
import { prepareReplayAppliedOperation } from '@zerospin/core/contracts/prepareReplayAppliedOperation';
import {
  assertReadProjection,
  captureReadProjections,
  makeProjectedReadModels,
} from '@zerospin/core/contracts/readProjection';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import { makeContractSpec } from '@zerospin/core/declaration/makeContractSpec';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import { makeGuard } from '@zerospin/core/guards/make/makeGuard';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { encodeRowAsResource } from '@zerospin/core/models/encodeRowAsResource';
import { getGraph } from '@zerospin/core/models/getGraph';
import { makeLimitedModel } from '@zerospin/core/models/make/makeLimitedModel';
import { makeModel, upgradeModel } from '@zerospin/core/models/make/makeModel';
import {
  captureProjectionSource,
  captureSelections,
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { modelId } from '@zerospin/core/models/modelId';
import { modelRef } from '@zerospin/core/models/modelRef';
import { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import { executeQuerySelection } from '@zerospin/core/models/reads/executeQuerySelection';
import { applySelectedResourcesTx } from '@zerospin/core/Node/applySelectedResourcesTx';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecBodySchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystem } from '@zerospin/core/system/types';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { primitives } from '@zerospin/shapes';
import { getColumns, noopEncoder, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { assert, type Equals } from 'tsafe';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
import { openTestDb } from '../../../tests/support/openTestDb.ts';

const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
const folderV1 = makeModel({
  definition: folder,
  version: 1,
  attributes: { label: primitives.text() },
  indexes: [],
});
const entryModel = defineModel({ name: 'entry', abbreviation: 'ent' });
const referencesFolder = {
  model: folder,
  nullable: false,
  relation: 'folder',
  inverse: 'entries',
} as const;
const detailsSchema = () =>
  Schema.Struct({
    labels: Schema.Array(Schema.String),
    enabled: Schema.Boolean,
  });
const entryV1 = makeModel({
  definition: entryModel,
  version: 1,
  attributes: {
    folderId: modelRef(referencesFolder),
    slug: primitives.text(),
    note: primitives.text({ nullable: true }),
    details: primitives.json({ schema: detailsSchema() }),
  },
  indexes: [
    {
      name: 'entry_folder_slug_unique',
      columns: ['folderId', 'slug'],
      unique: true,
    },
  ],
});

const { folderId, slug } = entryV1.attributes;
const folderModels = { folder: folderV1 };
const models = { ...folderModels, entry: entryV1 };
const graphDb = makeQueryDbVersion({ models });
const folderDb = makeQueryDbVersion({ models: folderModels });
const files = defineService({ name: 'files' });
const emptyContract = { version: 1, payload: {} } as const;
const createdAt = new Date('2020-01-02T03:04:05.000Z');
const updatedAt = new Date('2020-02-03T04:05:06.000Z');

describe('Persisted model references', () => {
  const user = defineAggregate({ name: 'user' });
  const store = defineService({ name: 'store' });
  // Shopping owns Cart locally and stores a Product ID from Marketplace.
  const cart = defineModel({ name: 'cart', abbreviation: 'crt' });
  const product = defineModel({ name: 'product', abbreviation: 'prd' });
  const cartV1 = makeModel({
    definition: cart,
    version: 1,
    attributes: {},
    indexes: [],
  });
  const cartItemV1 = makeModel({
    definition: defineModel({ name: 'cartItem', abbreviation: 'cit' }),
    version: 1,
    attributes: {
      cartId: modelRef({ model: cart, relation: 'cart', inverse: 'items' }),
      productId: modelId({ model: product }),
    },
    indexes: [],
  });
  const shoppingModels = { cart: cartV1, cartItem: cartItemV1 };
  const standalone = {
    systemName: 'standalone',
    aggregateName: 'user',
    aggregateVersion: 1,
    actorName: 'guest',
    actorVersion: 1,
    sessionName: 'cart',
    contracts: {},
  } as const;

  const incomplete = { cartItem: cartItemV1 };
  it.each([
    {
      family: 'Aggregate',
      declare: () =>
        makeAggregate({
          definition: user,
          version: 1,
          actors: {},
          // @ts-expect-error An Aggregate must declare Cart.
          models: incomplete,
        }),
    },
    {
      family: 'Service',
      declare: () =>
        makeService({
          definition: store,
          version: 1,
          // @ts-expect-error A Service must declare Cart.
          models: incomplete,
        }),
    },
    {
      family: 'Standalone worker',
      declare: () =>
        makeStandaloneWorkerRuntime({
          sessionKey: 'cart',
          ownership: Promise.resolve(),
          execution: {
            sessionDefinition: makeAggregateSessionDefinition<ISystem>()({
              identity: makeIdentity({ userId: primitives.text() }),
              ...standalone,
              models: incomplete,
            }),
          },
          openStorage: async () => {
            throw new Error(
              'A malformed worker must fail before opening storage',
            );
          },
        }),
    },
    {
      family: 'Standalone tab',
      declare: () =>
        makeStandaloneAggregateSession({
          // @ts-expect-error A standalone Session definition must include Cart.
          definition: makeAggregateSessionDefinition<ISystem>()({
            identity: makeIdentity({ userId: primitives.text() }),
            ...standalone,
            models: incomplete,
          }),
          sharedWorkerUrl: '/worker.js',
          aggregateId: 'one',
          identity: { userId: 'reader' },
          backupPath: RoutePattern.parse('/cart'),
        }),
    },
  ])('requires the referenced Cart in $family', ({ declare }) => {
    expect(declare).toThrow(
      'Reference "cartItem.cartId" must reference a registered table with one primary key',
    );
  });

  it('checks references against the portable release even when the registry has Cart', () => {
    const release = makeService({
      definition: store,
      version: 1,
      models: shoppingModels,
    });
    const system = makeSystem({
      name: 'shop',
      aggregates: {},
      services: { store: { releases: { 1: release } } },
    });
    const spec = structuredClone(makeSystemSpec({ system }));
    const missingId = structuredClone(spec);
    Reflect.deleteProperty(
      missingId.services.store!.modelVersions.cart![1]!.propertiesShape,
      'id',
    );
    expect(() =>
      Schema.decodeUnknownSync(SystemSpecBodySchema)(missingId),
    ).toThrow('Release store@1 must bind cart for cartItem.cartId');

    Reflect.deleteProperty(spec.services.store!.releases[1]!.models, 'cart');
    expect(() => Schema.decodeUnknownSync(SystemSpecBodySchema)(spec)).toThrow(
      'Release store@1 must bind cart for cartItem.cartId',
    );
  });

  const cartOperations = {
    createCart: cartV1.operations.create,
    addItem: cartItemV1.operations.create,
    removeCart: cartV1.operations.delete,
  };
  const edit = {
    version: 1,
    payload: {
      action: primitives.enum({
        values: ['create', 'dangling', 'remove', 'hidden'],
      }),
    },
    operations: cartOperations,
    program: Effect.fn('editCart')(function* (
      props: IContractProgramInput<
        { payload: { action: string } },
        typeof cartOperations
      >,
    ) {
      const { payload, operations } = props;
      if (payload.action === 'remove') {
        yield* operations.removeCart({ resourceId: 'crt_one' });
        return;
      }
      const create = payload.action === 'create';
      yield* operations.createCart({
        resourceId: create ? 'crt_one' : 'crt_rollback',
        attributes: {},
      });
      if (payload.action === 'hidden') return;
      yield* operations.addItem({
        resourceId: create ? 'cit_one' : 'cit_two',
        attributes: {
          cartId: create ? 'crt_one' : 'crt_missing',
          productId: 'prd_external',
        },
      });
    }),
  } as const;
  const editCart = makeContract({
    definition: defineAggregateContract('editCart'),
    ...edit,
  });
  const shop = makeQueryDbVersion({ models: shoppingModels });
  const aggregate = {
    aggregateName: 'user',
    aggregateVersion: 1,
    aggregateId: 'one',
  };
  const service = { serviceName: 'store', serviceVersion: 1 };
  const expectedCarts = [{ id: 'crt_one' }];
  const expectedItems = [
    { id: 'cit_one', cartId: 'crt_one', productId: 'prd_external' },
  ] as const;
  const refused = { code: 'operation-referential-integrity-failed' };

  const failures = [
    { action: 'dangling', reason: 'a missing Cart' },
    { action: 'remove', reason: 'deletion of a referenced Cart' },
  ] as const;
  const harnessFailures = [
    ...failures,
    { action: 'hidden', reason: 'creation outside the selected carts' },
  ] as const;
  it.effect.each([
    ...harnessFailures.map(failure => ({
      ...failure,
      family: 'Aggregate',
      address: aggregate,
    })),
    ...harnessFailures.map(failure => ({
      ...failure,
      family: 'Service',
      address: service,
    })),
  ])(
    '$family accepts an external Product ID and refuses $reason',
    ({ address, action }) =>
      Effect.gen(function* () {
        const release = { version: 1, models: shoppingModels } as const;
        const member = {
          version: 1,
          db: shop,
          selections: {
            cart: shop.findMany(cartV1, { where: { id: 'crt_one' } }),
            cartItem: shop.findMany(cartItemV1),
          },
          authentication: {
            identity: makeIdentity({ userId: primitives.text() }),
            credentialsSchema: Schema.String,
            authenticate: () => Effect.die('unused'),
          },
        } as const;
        const userV1 = makeAggregate({
          definition: user,
          ...release,
          actors: {
            member: makeActor({
              ...member,
              definition: defineAggregateActor({ name: 'member' }),
              contracts: { editCart },
            }),
          },
        });
        const storeV1 = makeService({
          definition: store,
          ...release,
          actors: {
            member: makeActor({
              ...member,
              definition: defineServiceActor({ name: 'member' }),
              contracts: {
                editCart: makeContract({
                  definition: defineServiceContract('editCart'),
                  ...edit,
                }),
              },
            }),
          },
        });
        const system = makeSystem({
          name: 'shop',
          aggregates: { user: { releases: { 1: userV1 } } },
          services: { store: { releases: { 1: storeV1 } } },
        });
        const harness = yield* makeSystemHarness({ system });
        const command = {
          ...address,
          origin: 'direct',
          actorName: 'member',
          actorVersion: 1,
          claims: { identity: { userId: 'member' }, claims: {} },
          commandName: 'editCart',
          contractVersion: 1,
        } as const;
        yield* harness.push({
          ...command,
          id: 'cmd_create',
          payload: { action: 'create' },
        });
        const exit = yield* Effect.exit(
          harness.push({ ...command, id: 'cmd_invalid', payload: { action } }),
        );
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value:
            action === 'hidden' ? { code: 'operation-row-not-found' } : refused,
        });
        const carts = shop.findMany(cartV1);
        const items = shop.findMany(cartItemV1);
        const { executeAggregateQuery, executeServiceQuery } =
          harness.systemApi;
        const rows =
          'aggregateName' in address
            ? [
                yield* executeAggregateQuery({ ...address, query: carts }),
                yield* executeAggregateQuery({ ...address, query: items }),
              ]
            : [
                yield* executeServiceQuery({ ...address, query: carts }),
                yield* executeServiceQuery({ ...address, query: items }),
              ];
        expect(rows).toMatchObject([expectedCarts, expectedItems]);
      }),
  );

  it('stages a connected Aggregate edit without a selected Cart row', async () => {
    allowOnlyLocalSqliteWasm();
    const session = makeMockAggregateSession({
      definition: makeAggregateSessionDefinition<ISystem>()({
        identity: makeIdentity({ userId: primitives.text() }),
        ...standalone,
        systemName: 'shop',
        models: shoppingModels,
        contracts: { editCart },
      }),
      aggregateId: 'one',
      identity: { userId: 'reader' },
    });
    try {
      await session.initialize();
      expect(
        stageAggregateSessionCommand({
          session,
          contractName: 'editCart',
          payload: { action: 'dangling' },
        }),
      ).toMatchObject({ _tag: 'Success' });
      const db = session.store.getState().initialized!.db;
      const items = db.query.cartItem.findMany({ with: { cart: true } }).sync();
      type IItem = ISessionModelRow<
        typeof session.sessionDefinition,
        'cartItem',
        { with: { cart: true } }
      >;
      assert<Equals<Extract<IItem['cart'], null>, null>>();
      assert<Equals<Extract<(typeof items)[number]['cart'], null>, null>>();
      expect(items).toMatchObject([
        { id: 'cit_two', cartId: 'crt_missing', cart: null },
      ]);
      expect(db.select().from(cartV1.drizzleSchema).all()).toMatchObject([
        { id: 'crt_rollback' },
      ]);
    } finally {
      await session.dispose();
    }
  });

  const guest = {
    systemName: 'standalone',
    actorName: 'guest',
    actorVersion: 1,
    sessionName: 'cart',
    models: incomplete,
  } as const;
  const resources = {
    cartItem: [
      {
        ...expectedItems[0],
        modelName: 'cartItem',
        version: 1,
        createdAt,
        updatedAt,
      },
    ],
  };
  it.each([
    {
      family: 'Aggregate',
      create: () =>
        makeMockAggregateSession({
          definition: makeAggregateSessionDefinition<ISystem>()({
            identity: makeIdentity({ userId: primitives.text() }),
            ...standalone,
            ...guest,
          }),
          aggregateId: 'one',
          identity: { userId: 'reader' },
          resources,
        }),
    },
    {
      family: 'Service',
      create: () =>
        makeMockServiceSession({
          definition: makeServiceSessionDefinition({
            identity: makeIdentity({ userId: primitives.text() }),
            ...guest,
            ...service,
          }),
          identity: { userId: 'reader' },
          resources,
        }),
    },
  ])('$family opens with Cart Items but no Cart model', async ({ create }) => {
    allowOnlyLocalSqliteWasm();
    const session = create();
    try {
      await session.initialize();
      const db = session.store.getState().initialized!.db;
      const items = db.query.cartItem.findMany().sync();
      expect(items).toMatchObject(expectedItems);
      expect(items[0]).not.toHaveProperty('cart');
      type IQuery = NonNullable<
        Parameters<typeof db.query.cartItem.findMany>[0]
      >;
      assert<Equals<Extract<keyof IQuery, 'with'>, never>>();
    } finally {
      await session.dispose();
    }
  });

  it('keeps same-ID items from separate Aggregates distinct in a mock Service Session', async () => {
    allowOnlyLocalSqliteWasm();
    const definition = makeServiceSessionDefinition({
      identity: makeIdentity({ userId: primitives.text() }),
      ...guest,
      ...service,
      models: {},
      aggregateModels: incomplete,
    });
    const items = ['one', 'two'].map(aggregateId => ({
      aggregateId,
      resource: {
        ...resources.cartItem[0]!,
        modelName: 'cartItem',
        version: 1,
      } as const,
    }));
    const session = makeMockServiceSession({
      definition,
      identity: { userId: 'reader' },
      resources: { cartItem: items },
    });
    try {
      await session.initialize();
      const { db } = session.store.getState().initialized!;
      const reads = makeContractReadDb({ db, ...definition });
      const rows = Effect.runSync(reads.findMany(cartItemV1));
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(expect.arrayContaining(items));
    } finally {
      await session.dispose();
    }
  });

  it.each(failures)(
    'standalone refuses $reason without edits or originals',
    async ({ action }) => {
      allowOnlyLocalSqliteWasm();
      const definition = makeAggregateSessionDefinition<ISystem>()({
        identity: makeIdentity({ userId: primitives.text() }),
        ...standalone,
        models: shoppingModels,
        contracts: { editCart },
      });
      // Mock and live tabs both use openAggregateReplica and the synchronous staging API.
      const session = makeMockAggregateSession({
        definition,
        standalone: true,
        aggregateId: 'one',
        identity: { userId: 'reader' },
      });
      try {
        await session.initialize();
        const input = { session, contractName: 'editCart' } as const;
        expect(
          stageAggregateSessionCommand({
            ...input,
            payload: { action: 'create' },
          }),
        ).toMatchObject({ _tag: 'Success' });
        const db = session.store.getState().initialized!.db;
        const { commands, sessionMetadata } =
          aggregateSessionRepoDbConfig.schema;
        const originals = db.select().from(commands).all();
        expect(originals).toHaveLength(1);
        expect(
          stageAggregateSessionCommand({ ...input, payload: { action } }),
        ).toMatchObject({ _tag: 'Failure', failure: refused });
        expect(db.select().from(commands).all()).toEqual(originals);
        expect(db.select().from(sessionMetadata).get()?.lastSessionIndex).toBe(
          1,
        );
        expect(db.select().from(cartV1.drizzleSchema).all()).toMatchObject(
          expectedCarts,
        );
        expect(db.select().from(cartItemV1.drizzleSchema).all()).toMatchObject(
          expectedItems,
        );
      } finally {
        await session.dispose();
      }
    },
  );
});

describe('Service release declarations', () => {
  const contract = defineServiceContract('changeFolder');
  const source = makeContract({ definition: contract, ...emptyContract });
  const changeFolder = makeServiceContractExtension(source, {
    models: {},
    operations: { create: folderV1.operations.create },
    program: ({ operations }) =>
      operations.create({
        resourceId: 'fld_changed',
        attributes: { label: 'Changed' },
      }),
  });
  it.each([
    {
      models: folderModels,
      grant: makeContract({ definition: contract, ...emptyContract }),
      reason: 'exact source contract',
    },
    { models: {}, grant: source, reason: 'must belong to its owner release' },
  ])('checks the extension binding: $reason', ({ models, grant, reason }) => {
    expect(() =>
      makeService({
        definition: files,
        version: 1,
        extensions: { changeFolder },
        models,
        contracts: { changeFolder: grant },
        actors: {},
      }),
    ).toThrow(reason);
  });

  const reservations = defineService({ name: 'reservations' });
  const inventory = defineService({ name: 'inventory' });
  const book = defineServiceContract('Book');
  const destination = defineServiceContract('Hold');
  const addFolder = {
    ...emptyContract,
    operations: { create: folderV1.operations.create },
  } as const;
  const hold = makeContract({
    definition: destination,
    ...addFolder,
    program: ({ operations }) =>
      operations.create({
        resourceId: 'fld_held',
        attributes: { label: 'Held' },
      }),
  });
  const release = { version: 1, models: {} } as const;
  it('keeps the original release spec stable after composition', () => {
    const originalBook = makeContract({
      definition: book,
      ...addFolder,
      program: ({ operations }) =>
        operations.create({
          resourceId: 'fld_booked',
          attributes: { label: 'Booked' },
        }),
    });

    const original = makeService({
      definition: reservations,
      version: 1,
      models: folderModels,
      contracts: { Book: originalBook },
      actors: {},
    });
    const expected = makeReleaseSpec(original);
    const successor = upgradeContract({ from: originalBook, version: 2 });
    const upgraded = upgradeService({
      version: 2,
      rebuildFrom: original,
      models: folderModels,
      contracts: { Book: successor },
    });
    makeSystem({
      name: 'booking',
      aggregates: {},
      services: {
        reservations: { releases: { 1: original, 2: upgraded } },
      },
    });
    expect(originalBook.next).toBe(successor);
    expect(Object.keys(makeReleaseSpec(upgraded).contracts.Book!)).toEqual([
      '1',
      '2',
    ]);
    expect(Object.keys(expected.contracts.Book!)).toEqual(['1']);
    expect(makeReleaseSpec(original)).toEqual(expected);
    expect(expected).toMatchObject({
      service: {
        name: 'reservations',
        version: 1,
        trustedContracts: { Book: 1 },
      },
      actors: {},
      contracts: { Book: { 1: { commandName: 'Book', version: 1 } } },
      models: { folder: { 1: { attributes: ['label'] } } },
    });
  });
  const reserve = makeCommandOperation({
    destination: { service: inventory, version: 1 },
    contract: hold,
  });
  const other = makeCommandOperation({
    destination: { service: files, version: 1 },
    contract: hold,
  });
  const Book = makeContract({
    definition: book,
    ...emptyContract,
    operations: { reserve, other },
    program: ({ operations }) =>
      operations
        .reserve({ payload: {} })
        .pipe(Effect.andThen(operations.other({ payload: {} }))),
  });
  const sourceRelease = makeService({
    definition: reservations,
    ...release,
    contracts: { Book },
    actors: {},
  });

  it('distinguishes swapped operation keys for the same destination set', () => {
    const swapped = makeContract({
      definition: book,
      ...emptyContract,
      operations: { reserve: other, other: reserve },
      program: ({ operations }) =>
        operations
          .reserve({ payload: {} })
          .pipe(Effect.andThen(operations.other({ payload: {} }))),
    });
    const second = makeService({
      definition: reservations,
      ...release,
      contracts: { Book: swapped },
      actors: {},
    });
    expect(makeContractSpec(Book).commandOperations.reserve).toMatchObject({
      destinationName: 'inventory',
    });
    expect(makeReleaseSpec(sourceRelease).contracts.Book?.[1]).toEqual(
      makeContractSpec(Book),
    );
    expect(
      makeReleaseSpec(second).contracts.Book?.[1]?.commandOperations.reserve,
    ).toMatchObject({
      destinationName: 'files',
    });
  });
  it.effect.each([
    {
      field: 'destination',
      replacement: { service: inventory, version: 1 },
    },
    {
      field: 'contract',
      replacement: makeContract({ definition: destination, ...emptyContract }),
    },
    { field: 'continuation', replacement: hold },
  ])(
    'rejects a substituted operation $field at execution',
    ({ field, replacement }) =>
      Effect.gen(function* () {
        const operation = yield* reserve.make({ payload: {} });
        const forged = { ...operation };
        Reflect.set(forged, field, replacement);
        const error = yield* Effect.flip(
          prepareCommandOperation({
            sourceRelease,
            declaration: { commandName: 'Book' },
            operation: forged,
          }),
        );
        expect(error.code).toBe('command-operation-destination-unregistered');
      }),
  );
  it('requires the exact trusted destination contract at composition', () => {
    const ungranted = makeService({
      definition: inventory,
      ...release,
      models: folderModels,
      actors: {
        operator: makeActor({
          definition: defineServiceActor({ name: 'operator' }),
          version: 1,
          db: folderDb,
          selections: { folder: folderDb.findMany(folderV1) },
          authentication: {
            identity: makeIdentity({ userId: primitives.text() }),
            credentialsSchema: Schema.String,
            authenticate: () => Effect.die('unused'),
          },
          contracts: { Hold: hold },
        }),
      },
    });
    const granted = makeService({
      definition: files,
      ...release,
      models: folderModels,
      contracts: { Hold: hold },
      actors: {},
    });
    expect(() =>
      makeSystem({
        name: 'booking',
        aggregates: {},
        services: {
          reservations: { releases: { 1: sourceRelease } },
          inventory: { releases: { 1: ungranted } },
          files: { releases: { 1: granted } },
        },
      }),
    ).toThrow(
      'inventory@1.Hold@1 must reference its exact trusted release contract',
    );
  });
});

const folderRow = {
  id: 'fld_one' as const,
  createdAt,
  updatedAt,
  label: 'One',
};
const entryRow = {
  id: 'ent_one' as const,
  createdAt,
  updatedAt,
  folderId: folderRow.id,
  slug: 'first',
  note: null,
  details: { labels: ['first', '雪'], enabled: true },
};

function openGraph() {
  return Effect.gen(function* () {
    const opened = yield* openTestDb(models);
    opened.db
      .insert(folderV1.drizzleSchema)
      .values(yield* folderV1.table.encodeRow(folderRow))
      .run();
    opened.db
      .insert(entryV1.drizzleSchema)
      .values(yield* entryV1.table.encodeRow(entryRow))
      .run();
    const rows = () => ({
      folders: opened.db.select().from(folderV1.drizzleSchema).all(),
      entries: opened.db.select().from(entryV1.drizzleSchema).all(),
    });
    return { ...opened, rows };
  });
}

const folderResource = { ...folderRow, modelName: 'folder', version: 1 };
const entryResource = {
  ...entryRow,
  modelName: 'entry',
  version: 1,
  details: JSON.stringify(entryRow.details),
};

describe('Actor selections', () => {
  const db = graphDb;
  it('requires the exact registered model even with matching name and version', () => {
    const copy = makeModel({
      definition: { name: 'folder', abbreviation: 'fld' },
      version: 1,
      attributes: folderV1.attributes,
      indexes: [],
    });
    expect(() => folderDb.findMany(copy)).toThrow(
      'exact declared model for folder',
    );
    // @ts-expect-error Only models registered in this database can be selected.
    expect(() => folderDb.findMany(entryV1)).toThrow(
      'exact declared model for entry',
    );
  });
  it.each([{ options: null }, { options: false }, { options: [] }])(
    'does not turn $options into an unrestricted read',
    ({ options }) => {
      // @ts-expect-error Invalid JavaScript options must never select all rows.
      expect(() => db.findMany(folderV1, options)).toThrow(
        'Read options must be a plain object',
      );
    },
  );
  it.each([
    { mode: 'findFirst', read: db.findFirst(folderV1) },
    { mode: 'columns', read: db.findMany(folderV1, { columns: { id: true } }) },
    {
      mode: 'relations',
      read: db.findMany(folderV1, { with: { entries: true } }),
    },
  ])('rejects $mode instead of complete rows', ({ read }) => {
    // @ts-expect-error Only whole-row findMany descriptions are Actor selections.
    expect(() => captureSelections(db, { folder: read })).toThrow(
      'Invalid query selection folder',
    );
  });
  it('refuses a selection from another database with the same model', () => {
    expect(() =>
      captureSelections(db, { folder: folderDb.findMany(folderV1) }),
    ).toThrow('Selection folder must query its query database model');
  });
});

describe('Actor SQL selections', () => {
  it.effect('captures RAW callbacks and nested encoders once', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      let calls = 0,
        encodes = 0;
      const parameter = sql.param('input', {
        mapToDriverValue: () => (++encodes === 1 ? 'first' : 'other'),
      });
      const folder = graphDb.findMany(folderV1, {
        where: {
          RAW: (row, { eq }) => eq(row.label, ++calls === 1 ? 'One' : 'Other'),
          entries: { RAW: row => sql`${row.slug} = ${parameter}` },
        },
      });
      const selections = captureSelections(graphDb, { folder });
      expect([calls, encodes]).toEqual([1, 1]);
      expect(JSON.stringify(selections.folder.definition)).toContain('first');
      expect(selections.folder.bind({}).params).toEqual(['One', 'first']);
      const resources = getGraph({ db, models, selections, identity: {} });
      expect(resources.map(row => row.id)).toEqual(['fld_one']);
      expect([calls, encodes]).toEqual([1, 1]);
    }),
  );
  it('rejects a noncanonical model in RAW SQL', () => {
    const other = upgradeModel({ from: folderV1, version: 2, attributes: {} });
    const folder = db.findMany(folderV1, {
      where: { RAW: () => sql`exists (select 1 from ${other.drizzleSchema})` },
    });
    expect(() => captureSelections(db, { folder })).toThrow('canonical model');
  });
  it('records scoped RAW columns separately from direct canonical references', () => {
    const db = graphDb;
    const folder = getColumns(db.config.schema.folder!).label!;
    const entry = getColumns(db.config.schema.entry!).slug!;
    const root = (scoped: boolean) =>
      captureSelections(db, {
        folder: db.findMany(folderV1, {
          where: { RAW: row => sql`${scoped ? row.label : folder} = ${'One'}` },
        }),
      }).folder;
    const nested = (scoped: boolean) =>
      captureSelections(db, {
        folder: db.findMany(folderV1, {
          where: {
            entries: {
              RAW: row => sql`${scoped ? row.slug : entry} = ${'first'}`,
            },
          },
        }),
      }).folder;
    expect(root(true).definition).not.toEqual(root(false).definition);
    expect(root(true).bind({}).sql).not.toEqual(root(false).bind({}).sql);
    expect(nested(true).definition).not.toEqual(nested(false).definition);
    expect(nested(true).bind({}).sql).not.toEqual(nested(false).bind({}).sql);
  });

  it('keeps outer and nested aliases distinct', () => {
    const tree = upgradeModel({
      from: folderV1,
      version: 2,
      attributes: {
        parentId: modelRef({
          model: folder,
          nullable: true,
          relation: 'parent',
          inverse: 'children',
        }),
      },
      indexes: [],
    });
    const db = makeQueryDbVersion({ models: { folder: tree } });
    let outerId: ReturnType<typeof sql>;
    const selected = captureSelections(db, {
      folder: db.findMany(tree, {
        where: {
          RAW: row => {
            outerId = sql`${row.id}`;
            return sql`1 = 1`;
          },
          parent: {
            RAW: row => sql`${row.id} = ${outerId}`,
          },
        },
      }),
    }).folder;
    const definition = JSON.stringify(selected.definition);
    expect(definition).toContain('"scoped-column",[],"folder","id"');
    expect(definition).toContain('"scoped-column",["parent"],"folder","id"');
  });

  const db = folderDb;
  const identity = Schema.Struct({ folderId: Schema.String });
  const placeholder = sql.placeholder('folderId');
  const column = getColumns(db.config.relations.folder!.table).id!;
  const changed = () => 'forged';
  const forge = <T extends object>(column: T) =>
    new Proxy(column, {
      get(target, key) {
        return key === 'mapToDriverValue'
          ? changed
          : Reflect.get(target, key, target);
      },
    });
  const invalidEncoder =
    'Identity placeholders require a canonical column or default encoder';
  it.each([
    { name: 'custom', encoder: { mapToDriverValue: changed } },
    { name: 'forged canonical', encoder: forge(column) },
  ])('rejects a $name encoder for an identity', ({ encoder }) => {
    const folder = db.findMany(folderV1, {
      where: {
        RAW: row => sql`${row.id} = ${sql.param(placeholder, encoder)}`,
      },
    });
    expect(() => captureSelections(db, { folder }, identity)).toThrow(
      invalidEncoder,
    );
  });
  it('rejects a forged scoped encoder', () => {
    const folder = db.findMany(folderV1, {
      where: {
        RAW: row => sql`${row.id} = ${sql.param(placeholder, forge(row.id))}`,
      },
    });
    expect(() => captureSelections(db, { folder }, identity)).toThrow(
      invalidEncoder,
    );
  });
  it.each([
    {
      name: 'canonical',
      encoder: column,
      folder: db.findMany(folderV1, {
        where: {
          RAW: row => sql`${row.id} = ${sql.param(placeholder, row.id)}`,
        },
      }),
    },
    {
      name: 'default',
      encoder: noopEncoder,
      folder: db.findMany(folderV1, {
        where: { RAW: row => sql`${row.id} = ${sql.param(placeholder)}` },
      }),
    },
  ])(
    'retains the $name identity binding and refuses recapture after tampering',
    ({ encoder, folder }) => {
      const selected = captureSelections(db, { folder }, identity).folder;
      const key = 'mapToDriverValue';
      const original = Object.getOwnPropertyDescriptor(encoder, key)!;
      Object.defineProperty(encoder, key, { ...original, value: changed });
      try {
        expect(selected.bind({ folderId: 'fld_one' }).params).toEqual([
          'fld_one',
        ]);
        expect(() => captureSelections(db, { folder }, identity)).toThrow(
          invalidEncoder,
        );
      } finally {
        Object.defineProperty(encoder, key, original);
      }
    },
  );
  it('captures orderBy and nested SQL encoders once, including null parameters', () => {
    let calls = 0;
    let innerCalls = 0;
    let nullCalls = 0;
    const selected = captureSelections(db, {
      folder: db.findMany(folderV1, {
        where: {
          RAW: row =>
            sql`${row.label} = ${sql.param('outer', {
              mapToDriverValue: () =>
                sql`${sql.param('inner', {
                  mapToDriverValue: () =>
                    ++innerCalls === 1 ? 'One' : 'Other',
                })}`,
            })} OR ${row.label} IS ${sql.param(null, {
              mapToDriverValue: () => {
                nullCalls++;
                return 'Other';
              },
            })}`,
        },
        orderBy: row =>
          sql`${row.label} = ${sql.param('order', {
            mapToDriverValue: () => (++calls === 1 ? 'One' : 'Other'),
          })}`,
      }),
    }).folder;
    expect([calls, innerCalls, nullCalls]).toEqual([1, 1, 0]);
    expect(selected.bind({}).params).toEqual(['One', null, 'One']);
    expect(JSON.stringify(selected.definition)).not.toContain('Other');
  });

  it('limits Service selection inputs to userId even when authentication returns more claims', () => {
    const claims = {
      identity: { userId: 'reader' },
      claims: { department: 'books' },
    };
    const authentication = {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.String,
      claimsSchema: Schema.Struct({ department: Schema.String }),
      authenticate: () => Effect.succeed(claims),
    };
    const release = (name: string) =>
      makeActor({
        definition: defineServiceActor({ name: 'reader' }),
        version: 1,
        db,
        exposedModels: db.models,
        session: {},
        authentication,
        authorize: () => Effect.void,
        selections: {
          folder: db.findMany(folderV1, {
            where: { id: { eq: sql.placeholder(name) } },
          }),
        },
      });
    const actor = release('userId');
    expect(Schema.is(actor.claimsSchema)(claims)).toBe(true);
    expect(Schema.is(actor.claimsSchema)({ department: 'books' })).toBe(false);
    expect(() => release('department')).toThrow(
      'selection identity field department',
    );
    const authenticationWithoutDepartment = {
      identity: authentication.identity,
      credentialsSchema: Schema.String,
      authenticate: () =>
        Effect.succeed({ identity: { userId: 'reader' }, claims: {} }),
    };
    expect(() =>
      // @ts-expect-error The inherited authorizer requires department.
      upgradeActor({
        from: actor,
        version: 2,
        authentication: authenticationWithoutDepartment,
      }),
    ).toThrow('Inherited Actor policy requires its original claim department');
    const extended = upgradeActor({
      from: actor,
      version: 2,
      authentication: {
        ...authentication,
        claimsSchema: Schema.Struct({
          ...authentication.claimsSchema.fields,
          team: Schema.String,
        }),
        authenticate: () =>
          Effect.succeed({
            ...claims,
            claims: { ...claims.claims, team: 'library' },
          }),
      },
    });
    expect(extended.authorize).toBe(actor.authorize);
  });
});

describe('Contract read projections', () => {
  const fields = {
    entry: { model: entryV1, fields: ['folderId', 'slug'] },
    folder: { model: folderV1, fields: ['label'] },
  } as const;
  const projected = makeProjectedReadModels(fields);
  const { entry, folder: projectedFolder } = projected;
  const visible = {
    id: entryRow.id,
    folderId: folderRow.id,
    slug: entryRow.slug,
  };
  const parent = { id: folderRow.id, label: folderRow.label };
  const requirement = {
    context: 'Contract',
    projectedModels: new Set(['entry', 'folder']),
    projection: fields.entry,
  };
  const compatible = upgradeModel({
    from: entryV1,
    version: 2,
    attributes: {
      slug: primitives.text({ defaultValue: 'new' }),
      extra: primitives.text(),
    },
  });
  const unique = upgradeModel({
    from: entryV1,
    version: 3,
    attributes: {
      folderId: modelRef({ ...referencesFolder, unique: true }),
    },
  });
  const single = { model: unique, fields: ['folderId'] } as const;

  it.each([
    { key: 'other', fields: [], reason: 'key other must match its model' },
    {
      key: 'entry',
      fields: ['slug', 'slug'],
      reason: 'entry contains duplicate fields',
    },
    {
      key: 'entry',
      fields: ['toString'],
      reason: 'entry.toString is not a model field',
    },
  ])('rejects an invalid projection: $reason', ({ key, fields, reason }) => {
    expect(() =>
      captureReadProjections({ [key]: { model: entryV1, fields } }),
    ).toThrow(reason);
  });

  it.effect('limits Actor rows and nested columns', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();

      const limited = makeLimitedModel({
        definition: entryModel,
        version: 1,
        attributes: { folderId, slug },
        indexes: [],
      });
      const eq = sql.placeholder('userId');
      const actor = makeActor({
        definition: defineServiceActor({ name: 'reader' }),
        version: 1,
        db: graphDb,
        exposedModels: { ...folderModels, entry: limited },
        session: {},
        authentication: {
          identity: makeIdentity({ userId: primitives.text() }),
          credentialsSchema: Schema.String,
          authenticate: () =>
            Effect.succeed({ identity: { userId: folderRow.id }, claims: {} }),
        },
        selections: {
          folder: graphDb.findMany(folderV1, { where: { id: { eq } } }),
          entry: graphDb.findMany(entryV1, { where: { folderId: { eq } } }),
        },
      });
      expect(
        Reflect.set(entry.table.shape, 'note', entryV1.table.shape.note),
      ).toBe(false);
      const reader = (userId: string) =>
        scopeContractReadDb(
          makeActorContractReadDb({
            db,
            actor,
            identity: { userId },
            models: fields,
          }),
          projected,
        );
      expect(
        yield* reader(folderRow.id).findMany(entry, { with: { folder: true } }),
      ).toEqual([{ ...visible, folder: parent }]);
      expect(yield* reader('fld_hidden').findMany(entry)).toEqual([]);

      const filtered = makeActorContractReadDb({
        db,
        models: fields,
        identity: { userId: folderRow.id },
        actor: {
          ...actor,
          capturedSelections: captureSelections(graphDb, {
            folder: graphDb.findMany(folderV1, {
              where: { label: 'excluded' },
            }),
            entry: graphDb.findMany(entryV1),
          }),
        },
      });
      const rows = yield* scopeContractReadDb(filtered, projected).findMany(
        entry,
        {
          with: { folder: true },
        },
      );
      assert<Equals<Extract<(typeof rows)[number]['folder'], null>, null>>();
      expect(rows).toEqual([{ ...visible, folder: null }]);

      const entries = makeQueryDbVersion({ models: { entry: entryV1 } });
      const childOnly = makeActorContractReadDb({
        db,
        models: { entry: fields.entry },
        identity: { userId: folderRow.id },
        actor: {
          db: entries,
          capturedSelections: captureSelections(entries, {
            entry: entries.findMany(entryV1),
          }),
        },
      });
      expect(
        yield* scopeContractReadDb(childOnly, { entry }).findMany(entry),
      ).toEqual([visible]);
    }),
  );
  it.effect('applies contract filters after the Actor selection limit', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const otherFolder = {
        ...folderRow,
        id: 'fld_other',
        label: 'Other',
      } as const;
      db.insert(folderV1.drizzleSchema)
        .values(yield* folderV1.table.encodeRow(otherFolder))
        .run();
      const selected = { ...entryRow, id: 'ent_two', slug: 'second' } as const;
      const excluded = {
        ...entryRow,
        id: 'ent_three',
        slug: 'third',
        folderId: otherFolder.id,
      } as const;
      db.insert(entryV1.drizzleSchema)
        .values([
          yield* entryV1.table.encodeRow(selected),
          yield* entryV1.table.encodeRow(excluded),
        ])
        .run();
      const actor = {
        db: graphDb,
        capturedSelections: captureSelections(graphDb, {
          entry: graphDb.findMany(entryV1, {
            where: { folder: { label: 'One' } },
            orderBy: { slug: 'desc' },
            limit: 1,
          }),
        }),
      };
      const reader = scopeContractReadDb(
        makeActorContractReadDb({
          db,
          actor,
          identity: {},
          models: { entry: fields.entry },
        }),
        { entry },
      );
      expect(yield* reader.findMany(entry)).toEqual([
        { id: 'ent_two', folderId: 'fld_one', slug: 'second' },
      ]);
      expect(
        yield* reader.findMany(entry, { where: { slug: 'first' } }),
      ).toEqual([]);
    }),
  );
  it.effect('restricts scoped and authored model reads', () =>
    Effect.gen(function* () {
      const { readDb } = yield* openGraph();
      const scoped = scopeContractReadDb(readDb, projected);
      expect(
        yield* scoped.findMany(entryV1, { with: { folder: true } }),
      ).toEqual([{ ...visible, folder: parent }]);
      expect(
        yield* scoped.findFirst(projectedFolder, { with: { entries: true } }),
      ).toEqual({ ...parent, entries: [visible] });
      expect(
        yield* scoped.findFirst(entry, {
          columns: { id: false, folderId: false, slug: false },
        }),
      ).toEqual({});
    }),
  );
  it.effect('refuses a predicate on a hidden field', () =>
    Effect.gen(function* () {
      const scoped = scopeContractReadDb(
        (yield* openGraph()).readDb,
        projected,
      );
      // @ts-expect-error The Entry projection omits note even for filters.
      const denied = scoped.findMany(entry, { where: { note: { eq: null } } });
      const exit = yield* Effect.exit(denied);
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
        code: 'contract-read-relation-out-of-scope',
      });
    }),
  );
  it.effect('requires the scoped model even after compatible additions', () =>
    Effect.gen(function* () {
      expect(() =>
        assertReadProjection({ ...requirement, model: compatible }),
      ).not.toThrow();
      const scoped = scopeContractReadDb(
        (yield* openGraph()).readDb,
        projected,
      );
      const exit = yield* Effect.exit(scoped.findFirst(compatible));
      expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
        code: 'contract-read-model-out-of-scope',
      });
    }),
  );
  const nullable = upgradeModel({
    from: entryV1,
    version: 4,
    attributes: { slug: primitives.text({ nullable: true }) },
  });
  const otherCodec = upgradeModel({
    from: entryV1,
    version: 5,
    attributes: {
      details: primitives.json({ schema: detailsSchema() }),
    },
  });
  it.each([
    { field: 'slug', projection: fields.entry, model: nullable },
    {
      field: 'details',
      projection: { model: entryV1, fields: ['details'] },
      model: otherCodec,
    },
    { field: 'folderId', projection: fields.entry, model: unique },
    { field: 'folderId', projection: single, model: entryV1 },
  ])(
    'refuses incompatible entry.$field on model v$model.version',
    ({ projection, model, field }) => {
      expect(() =>
        assertReadProjection({ ...requirement, projection, model }),
      ).toThrow(`Contract read field entry.${field} is incompatible`);
    },
  );
  it('ignores reference uniqueness without an inverse projection', () => {
    expect(() =>
      assertReadProjection({
        ...requirement,
        projectedModels: new Set(['entry']),
        model: unique,
      }),
    ).not.toThrow();
  });
  it.effect('preserves inverse cardinality in specs and rows', () =>
    Effect.gen(function* () {
      const contract = defineServiceContract('readEntries');
      const many = makeContract({
        definition: contract,
        ...emptyContract,
        models: fields,
      });
      const one = makeContract({
        definition: contract,
        ...emptyContract,
        models: { ...fields, entry: single },
      });
      expect(makeContractSpec(many).models.entry?.fields.folderId?.unique).toBe(
        false,
      );
      expect(makeContractSpec(one).models.entry?.fields.folderId?.unique).toBe(
        true,
      );
      const { db, readDb } = yield* openTestDb({
        ...folderModels,
        entry: unique,
      });
      db.insert(folderV1.drizzleSchema)
        .values(yield* folderV1.table.encodeRow(folderRow))
        .run();
      db.insert(unique.drizzleSchema)
        .values(yield* unique.table.encodeRow(entryRow))
        .run();
      const projected = makeProjectedReadModels(one.models);
      const scoped = scopeContractReadDb(readDb, projected);
      expect(
        yield* scoped.findFirst(projected.folder!, {
          with: { entries: true },
        }),
      ).toEqual({
        ...parent,
        entries: { id: entryRow.id, folderId: folderRow.id },
      });
    }),
  );
  it('keeps captured requirements across source mutation and upgrade', () => {
    const model = makeModel({
      definition: folder,
      version: 1,
      attributes: { label: primitives.text() },
      indexes: [],
    });
    const original = makeContract({
      definition: defineServiceContract('readFolder'),
      ...emptyContract,
      models: { folder: { model, fields: ['label'] } },
    });
    const expected = makeContractSpec(original).models;
    Reflect.set(model.table.shape.label, 'nullable', true);
    expect(() =>
      assertReadProjection({
        ...requirement,
        projection: original.models.folder,
        model,
      }),
    ).toThrow('Contract read field folder.label is incompatible');
    const upgraded = upgradeContract({ from: original, version: 2 });
    expect(makeContractSpec(original).models).toEqual(expected);
    expect(makeContractSpec(upgraded).models).toEqual(expected);
  });
  it.effect('restricts guards to required fields', () =>
    Effect.gen(function* () {
      const { readDb } = yield* openGraph();
      const shared = makeGuard({
        models: { entry: { model: entryV1, fields: ['slug'] } },
        payload: Schema.Struct({}),
        program: ({ db }) =>
          Effect.gen(function* () {
            expect(yield* db.findFirst(entryV1)).toEqual({
              id: entryRow.id,
              slug: entryRow.slug,
            });
          }),
      });
      yield* shared({
        db: scopeContractReadDb(readDb, projected),
        payload: {},
      });
      const db = scopeContractReadDb(
        readDb,
        makeProjectedReadModels({
          entry: { model: entryV1, fields: ['folderId'] },
        }),
      );
      // @ts-expect-error The calling contract lacks the guard's required slug field.
      expect(() => shared({ db, payload: {} })).toThrow(
        'Guard read field entry.slug is incompatible',
      );
    }),
  );
});

describe('Model rows and resource envelopes', () => {
  const json = ' { "enabled" : true, "labels" : ["first", "雪"] } ';
  const replacement = {
    ...entryResource,
    id: 'ent_replaced',
    slug: 'new',
    details: json,
  };

  it.effect('stores exact JSON bytes without metadata', () =>
    Effect.gen(function* () {
      const { db, rows } = yield* openGraph();
      expect(
        db.values(sql`PRAGMA table_info("entry")`).map(row => row[1]),
      ).toEqual(Object.keys(entryRow));
      expect(yield* entryV1.table.decodeRow(rows().entries[0]!)).toEqual(
        entryRow,
      );
      const decoded = db.query.entry.findFirst().sync()!;
      expect(yield* encodeRowAsResource(entryV1, decoded)).toEqual(
        entryResource,
      );
      const delta = { upserted: [folderResource, replacement], deleted: [] };
      yield* makeTx('replaceResources')(function* (tx) {
        yield* applySelectedResourcesTx({
          tx,
          sessionDefinition: { models },
          delta,
          replace: true,
        });
      })(db);
      const { entries } = rows();
      expect(entries).toHaveLength(1);
      const installed = entries[0]!;
      expect(installed).toMatchObject({ details: json });
      expect(makeResourceFromEncodedRow(installed, entryV1)).toEqual(
        replacement,
      );
    }),
  );
  it.effect.each([
    { field: 'modelName', changed: { modelName: 'missing' } },
    { field: 'version', changed: { version: 2 } },
  ])('rejects a forged $field when publishing a resource', ({ changed }) =>
    Effect.gen(function* () {
      const input = { ...entryRow, ...changed };
      expect(
        (yield* Effect.flip(encodeRowAsResource(entryV1, input))).code,
      ).toBe('model-current-resource-identity-invalid');
      expect(() =>
        makeResourceFromEncodedRow({ ...replacement, ...changed }, entryV1),
      ).toThrow(
        expect.objectContaining({ code: 'node-resource-model-invalid' }),
      );
    }),
  );
  const wrongModel = 'node-resource-model-invalid';
  const invalid = 'node-resource-invalid';
  it.effect.each([
    { field: 'model', changed: { modelName: 'missing' }, code: wrongModel },
    { field: 'version', changed: { version: 2 }, code: wrongModel },
    { field: 'id', changed: { id: folderRow.id }, code: invalid },
    { field: 'extra column', changed: { extra: 0 }, code: invalid },
    { field: 'JSON', changed: { details: '{' }, code: invalid },
  ])(
    'rejects the replacement before writing rows for invalid $field',
    ({ changed, code }) =>
      Effect.gen(function* () {
        const { db, rows } = yield* openGraph();
        const before = rows();
        const bad = { ...replacement, id: 'ent_invalid', ...changed };
        const delta = {
          upserted: [folderResource, replacement, bad],
          deleted: [],
        };
        const exit = yield* Effect.exit(
          makeTx('replaceResources')(function* (tx) {
            yield* applySelectedResourcesTx({
              tx,
              sessionDefinition: { models },
              delta,
              replace: true,
            });
          })(db),
        );
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          code,
        });
        expect(rows()).toEqual(before);
      }),
  );
  it.effect.each([
    { modelName: 'missing', code: wrongModel },
    { modelName: 'entry', code: invalid },
  ])(
    'refuses a folder ID when deleting from $modelName',
    ({ modelName, code }) =>
      Effect.gen(function* () {
        const { db, rows } = yield* openGraph();
        const before = rows();
        const deleted = [
          { modelName: 'entry', id: entryRow.id },
          { modelName, id: folderRow.id },
        ];
        const exit = yield* Effect.exit(
          makeTx('deleteResources')(function* (tx) {
            yield* applySelectedResourcesTx({
              tx,
              sessionDefinition: { models },
              delta: { deleted, upserted: [] },
            });
          })(db),
        );
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          code,
        });
        expect(rows()).toEqual(before);
      }),
  );
  const attributes = {
    folderId: folderRow.id,
    slug: 'first',
    note: null,
    details: JSON.stringify(entryRow.details),
  };
  const portable = {
    modelName: 'entry',
    modelVersion: 1,
    operationName: 'create',
    resourceId: entryRow.id,
    body: JSON.stringify({ attributes }),
  } as const;
  const controller = { models };
  const codec = operationCodecs(entryV1).operations.create;
  it.effect('decodes a portable create on the exact model', () =>
    Effect.gen(function* () {
      const operation = yield* prepareReplayAppliedOperation({
        controller,
        operation: portable,
      });
      expect(operation.model).toBe(entryV1);
      expect(operation.body).toMatchObject({
        attributes: { details: entryRow.details },
      });
    }),
  );
  const unavailable = 'replay-operation-model-version-unavailable';
  const badOperation = 'replay-current-applied-operation-invalid';
  it.effect.each([
    { field: 'model', changed: { modelName: 'missing' }, code: unavailable },
    { field: 'version', changed: { modelVersion: 2 }, code: unavailable },
    {
      field: 'zero version',
      changed: { modelVersion: 0 },
      code: 'replay-operation-envelope-invalid',
    },
    { field: 'id', changed: { resourceId: folderRow.id }, code: badOperation },
    { field: 'body', changed: { body: '{}' }, code: badOperation },
  ])('refuses a portable create with invalid $field', ({ changed, code }) =>
    Effect.gen(function* () {
      const operation = { ...portable, ...changed };
      expect(
        yield* Effect.flip(Schema.decodeUnknownEffect(codec)(operation)),
      ).toBeInstanceOf(Schema.SchemaError);
      const refusal = yield* Effect.flip(
        prepareReplayAppliedOperation({ controller, operation }),
      );
      expect(refusal.code).toBe(code);
    }),
  );
  it.effect('rolls back a duplicate composite key', () =>
    Effect.gen(function* () {
      const { db, rows } = yield* openGraph();
      const index = db
        .values(sql`PRAGMA index_list("entry")`)
        .find(row => row[1] === 'entry_folder_slug_unique');
      expect(index?.[2]).toBe(1);
      expect(
        db
          .values(sql`PRAGMA index_info("entry_folder_slug_unique")`)
          .map(row => row[2]),
      ).toEqual(['folderId', 'slug']);
      const before = rows();
      const newFolder = yield* folderV1.table.encodeRow({
        ...folderRow,
        id: 'fld_rolledback',
      });
      const conflict = yield* entryV1.table.encodeRow({
        ...entryRow,
        id: 'ent_duplicate',
      });
      const duplicate = yield* makeTx('rejectDuplicateModelPair')(
        function* (tx) {
          tx.insert(folderV1.drizzleSchema).values(newFolder).run();
          tx.insert(entryV1.drizzleSchema).values(conflict).run();
        },
      )(db).pipe(Effect.exit);
      expect(
        Exit.isFailure(duplicate) && Cause.squash(duplicate.cause),
      ).toMatchObject({
        cause: {
          code: 19,
          message: 'UNIQUE constraint failed: entry.folderId, entry.slug',
        },
      });
      expect(rows()).toEqual(before);
    }),
  );
});

describe('Contract and portable queries', () => {
  const query = graphDb;
  const options = {
    where: { folder: { label: { eq: 'One' } } },
    with: { folder: true },
    orderBy: { slug: 'asc' },
  } as const;
  const selection = query.findMany(entryV1, options);
  const { request } = prepareReadQuery(selection);
  const absent = { where: { slug: 'missing' } };
  it.effect('limits required reads and reports RowNotFound', () =>
    Effect.gen(function* () {
      const { readDb } = yield* openGraph();
      expect(yield* readDb.findFirstOrThrow(entryV1, options)).toEqual({
        ...entryRow,
        folder: folderRow,
      });
      expect(
        yield* readDb.findFirstOrThrow(entryV1, {
          columns: {},
          with: { folder: { columns: { label: true } } },
        }),
      ).toEqual({ folder: { label: 'One' } });
      expect(yield* readDb.findFirst(entryV1, absent)).toBeUndefined();
      const error = yield* Effect.flip(
        readDb.findFirstOrThrow(entryV1, absent),
      );
      expect(error.toJson()).toEqual(RowNotFound.make().toJson());
    }),
  );
  it.effect('maps reordered owner columns and relations', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const { details, note } = entryV1.attributes;
      const entry = makeModel({
        definition: entryModel,
        version: 1,
        attributes: { details, note, slug, folderId },
        indexes: entryV1.indexes,
      });
      const owner = { db, models: { ...folderModels, entry } };
      expect(yield* executeQuerySelection({ ...owner, selection })).toEqual([
        { ...entryRow, folder: folderRow },
      ]);
      const children = query.findFirst(folderV1, { with: { entries: true } });
      expect(
        yield* executeQuerySelection({ ...owner, selection: children }),
      ).toEqual({ ...folderRow, entries: [entryRow] });
    }),
  );
  it.effect('omits disabled relations and their models', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const selection = query.findFirst(folderV1, { with: { entries: false } });
      const { request } = prepareReadQuery(selection);
      expect(request.config).toEqual({ with: {} });
      expect(Object.keys(request.models)).toEqual(['folder']);
      expect(
        yield* executeQuerySelection({ db, models: folderModels, selection }),
      ).toEqual(folderRow);
    }),
  );
  it.effect('applies top-level and nested offsets without a limit', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const selection = query.findMany(entryV1, { offset: 1 });
      const nested = query.findFirst(folderV1, {
        with: { entries: { offset: 1 } },
      });
      const projected = captureProjectionSource(selection);
      expect(projected.definition.config).toEqual(['record', { offset: 1 }]);
      expect(projected.all(db, {})).toEqual([]);
      expect(yield* executeQuerySelection({ db, models, selection })).toEqual(
        [],
      );
      expect(
        yield* executeQuerySelection({ db, models, selection: nested }),
      ).toEqual({ ...folderRow, entries: [] });
    }),
  );
  it.effect('returns only selected columns from a full owner model', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const selection = query.findFirst(entryV1, { columns: { slug: true } });
      expect(yield* executeQuerySelection({ db, models, selection })).toEqual({
        slug: entryRow.slug,
      });
    }),
  );
  it.effect('returns only the declared columns on the limited owner', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const limited = makeLimitedModel({
        definition: entryModel,
        version: 1,
        attributes: { slug },
        indexes: [],
      });
      const models = { entry: limited };
      const selection = makeQueryDbVersion({ models }).findMany(limited);
      expect(yield* executeQuerySelection({ db, models, selection })).toEqual([
        { id: entryRow.id, createdAt, updatedAt, slug: entryRow.slug },
      ]);
      const query = prepareReadQuery(selection).request;
      expect(() =>
        compileReadQuery({ models: { entry: entryV1 }, query }),
      ).toThrow('Read model entry does not match the owner model');
    }),
  );
  it.effect('distinguishes an empty collection from an absent row', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const many = query.findMany(entryV1, absent);
      const first = query.findFirst(entryV1, absent);
      expect(
        yield* executeQuerySelection({ db, models, selection: many }),
      ).toEqual([]);
      expect(
        yield* executeQuerySelection({ db, models, selection: first }),
      ).toBeUndefined();
    }),
  );
  it.effect('captures whole rows with relation and ordering', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      const { where, orderBy } = options;
      const selected = captureProjectionSource(
        query.findMany(entryV1, { where, orderBy }),
      );
      expect(selected.all(db, {})).toEqual([
        yield* encodeRowAsResource(entryV1, entryRow),
      ]);
    }),
  );
  const entry = request.models.entry!;
  const otherVersion = { ...request.models, entry: { ...entry, version: 2 } };
  const exact = 'Read must declare exactly the referenced owner models';
  it.each([
    {
      cause: 'a missing relation model',
      changed: { models: { entry } },
      reason: exact,
    },
    { cause: 'an unused model', changed: { config: {} }, reason: exact },
    {
      cause: 'the wrong model version',
      changed: { models: otherVersion },
      reason: 'Read model entry does not match the owner model',
    },
  ])('rejects the query with $cause', ({ changed, reason }) => {
    expect(() =>
      compileReadQuery({ models, query: { ...request, ...changed } }),
    ).toThrow(reason);
  });
  const invalid = 'contract-read-filter-invalid';
  const hidden = 'contract-read-relation-out-of-scope';
  const denied = [
    {
      config: { columns: { modelName: true } },
      code: invalid,
      error: 'Invalid read column entry.modelName',
    },
    {
      config: { with: { folder: { columns: { version: true } } } },
      code: invalid,
      error: 'Invalid read column folder.version',
    },
    {
      config: { where: { version: { eq: 1 } } },
      code: hidden,
      error: 'Unknown read filter entry.version',
    },
    {
      config: { where: { folder: { modelName: { eq: 'folder' } } } },
      code: hidden,
      error: 'Unknown read filter folder.modelName',
    },
    {
      config: { orderBy: { modelName: 'asc' } },
      code: invalid,
      error: 'Invalid read order entry.modelName',
    },
    {
      config: { with: { folder: { orderBy: { version: 'asc' } } } },
      code: invalid,
      error: 'Invalid read order folder.version',
    },
    {
      config: { with: { missing: true } },
      code: hidden,
      error: 'Unknown read relation entry.missing',
    },
  ];
  it.effect.each(denied)(
    'rejects contract reads with $error',
    ({ config, code }) =>
      Effect.gen(function* () {
        const { readDb } = yield* openGraph();
        // @ts-expect-error JavaScript callers can supply undeclared fields and relations.
        const exit = yield* Effect.exit(readDb.findMany(entryV1, config));
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          code,
        });
      }),
  );
  it.each(denied)('rejects portable reads with $error', ({ config, error }) => {
    expect(() =>
      compileReadQuery({ models, query: { ...request, config } }),
    ).toThrow(error);
  });
  it.each([
    {
      config: { where: { modelName: { eq: 'entry' } } },
      reason: 'Unknown selection filter entry.modelName',
    },
    {
      config: { where: { folder: { version: { eq: 1 } } } },
      reason: 'Unknown selection filter folder.version',
    },
    {
      config: { orderBy: { version: 'asc' } },
      reason: 'Invalid selection order entry.version',
    },
  ])('rejects authored reads with $reason', ({ config, reason }) => {
    // @ts-expect-error The authored JavaScript options name undeclared fields.
    const invalid = query.findMany(entryV1, config);
    expect(() => captureProjectionSource(invalid)).toThrow(reason);
  });
});
