import { describe, expect, it } from '@effect/vitest';
import { RoutePattern } from '@remix-run/route-pattern';
import type { ISessionModelRow } from '@zerospin/browser/ISessionModelRow';
import { makeMockAggregateSession } from '@zerospin/browser/makeMockAggregateSession';
import { makeMockServiceSession } from '@zerospin/browser/makeMockServiceSession';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import { makeAgentCommandRef } from '@zerospin/core/agent/makeAgentCommandRef';
import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';
import { makeAgentViewMaterialization } from '@zerospin/core/agent/materializeAgentView';
import { pendingAgentWakesDbConfig } from '@zerospin/core/agent/pendingAgentWakesDbConfig';
import type { IAgentStagedCommand } from '@zerospin/core/agent/runAgentWake';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeActorContractReadDb } from '@zerospin/core/contracts/make/makeActorContractReadDb';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { scopeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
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
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { makeGuard } from '@zerospin/core/guards/make/makeGuard';
import { defineModel } from '@zerospin/core/models/defineModel';
import { encodeRowAsResource } from '@zerospin/core/models/encodeRowAsResource';
import { getGraph } from '@zerospin/core/models/getGraph';
import { makeLimitedModelVersion } from '@zerospin/core/models/make/makeLimitedModelVersion';
import {
  makeModelVersion,
  upgradeModelVersion,
} from '@zerospin/core/models/make/makeModelVersion';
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
import { makeSelectedResourceDelta } from '@zerospin/core/models/reads/makeSelectedResourceDelta';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import { applySelectedResourcesTx } from '@zerospin/core/Node/applySelectedResourcesTx';
import { makeResourceFromEncodedRow } from '@zerospin/core/Node/resourceEnvelope';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { updateServiceActorRelease } from '@zerospin/core/serviceActor/updateServiceActorRelease';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import type { ISystem } from '@zerospin/core/system/types';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { CuidFactory, primitives } from '@zerospin/shapes';
import { getColumns, noopEncoder, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { TestClock } from 'effect/testing';
import { assert, type Equals } from 'tsafe';

import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
import { openTestDb } from '../../../tests/support/openTestDb.ts';

const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
const folderV1 = makeModelVersion(folder, {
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
const entryV1 = makeModelVersion(entryModel, {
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
  const cartV1 = makeModelVersion(cart, {
    version: 1,
    attributes: {},
    indexes: [],
  });
  const cartItemV1 = makeModelVersion(
    defineModel({ name: 'cartItem', abbreviation: 'cit' }),
    {
      version: 1,
      attributes: {
        cartId: modelRef({ model: cart, relation: 'cart', inverse: 'items' }),
        productId: modelId({ model: product }),
      },
      indexes: [],
    },
  );
  const shoppingModels = { cart: cartV1, cartItem: cartItemV1 };
  const standalone = {
    systemName: 'standalone',
    aggregateName: 'user',
    aggregateVersion: 1,
    actorName: 'guest',
    actorVersion: 1,
    sessionName: 'cart',
    claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
    contracts: {},
  } as const;

  const incomplete = { cartItem: cartItemV1 };
  it.each([
    {
      family: 'Aggregate',
      declare: () =>
        makeAggregateRelease(user, {
          version: 1,
          actors: {},
          // @ts-expect-error An Aggregate must declare Cart.
          models: incomplete,
        }),
    },
    {
      family: 'Service',
      declare: () =>
        makeServiceRelease(store, {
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
            ...standalone,
            models: incomplete,
          }),
          sharedWorkerUrl: '/worker.js',
          claims: { aggregateId: 'one' },
          backupPath: RoutePattern.parse('/cart'),
        }),
    },
  ])('requires the referenced Cart in $family', ({ declare }) => {
    expect(declare).toThrow(
      'Reference "cartItem.cartId" must reference a registered table with one primary key',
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
      action: primitives.enum({ values: ['create', 'dangling', 'remove'] }),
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
      yield* operations.addItem({
        resourceId: create ? 'cit_one' : 'cit_two',
        attributes: {
          cartId: create ? 'crt_one' : 'crt_missing',
          productId: 'prd_external',
        },
      });
    }),
  } as const;
  const editCart = makeAggregateContractRelease(
    defineAggregateContract('editCart'),
    edit,
  );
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
  it.effect.each([
    ...failures.map(failure => ({
      ...failure,
      family: 'Aggregate',
      address: aggregate,
    })),
    ...failures.map(failure => ({
      ...failure,
      family: 'Service',
      address: service,
    })),
  ])(
    '$family accepts an external Product ID and refuses $reason',
    ({ address, action }) =>
      Effect.gen(function* () {
        const release = { version: 1, models: shoppingModels } as const;
        const userV1 = makeAggregateRelease(user, {
          ...release,
          actors: {},
          system: { editCart },
        });
        const storeV1 = makeServiceRelease(store, {
          ...release,
          system: {
            editCart: makeServiceContractRelease(
              defineServiceContract('editCart'),
              edit,
            ),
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
          kind: 'system',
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
        expect(Exit.findErrorOption(exit)).toMatchObject({ value: refused });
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
        ...standalone,
        systemName: 'shop',
        models: shoppingModels,
        contracts: { editCart },
      }),
      claims: { aggregateId: 'one' },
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
            ...standalone,
            ...guest,
          }),
          claims: { aggregateId: 'one' },
          resources,
        }),
    },
    {
      family: 'Service',
      create: () =>
        makeMockServiceSession({
          definition: makeServiceSessionDefinition({ ...guest, ...service }),
          claims: { userId: 'one' },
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

  it.each(failures)(
    'standalone refuses $reason without edits or originals',
    async ({ action }) => {
      allowOnlyLocalSqliteWasm();
      const definition = makeAggregateSessionDefinition<ISystem>()({
        ...standalone,
        models: shoppingModels,
        contracts: { editCart },
      });
      // Mock and live tabs both use openAggregateReplica and the synchronous staging API.
      const session = makeMockAggregateSession({
        definition,
        standalone: true,
        claims: { aggregateId: 'one' },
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
  const source = makeServiceContractRelease(contract, emptyContract);
  const changeFolder = makeServiceContractExtension(source, {
    models: {},
    operations: { create: folderV1.operations.create },
    program: () => Effect.void,
  });
  it.each([
    {
      models: folderModels,
      grant: makeServiceContractRelease(contract, emptyContract),
      reason: 'exact source contract',
    },
    { models: {}, grant: source, reason: 'must belong to its owner release' },
  ])('checks the extension binding: $reason', ({ models, grant, reason }) => {
    expect(() =>
      makeServiceRelease(files, {
        version: 1,
        extensions: { changeFolder },
        models,
        system: { changeFolder: grant },
      }),
    ).toThrow(reason);
  });

  const reservations = defineService({ name: 'reservations' });
  const inventory = defineService({ name: 'inventory' });
  const book = defineServiceContract('Book');
  const destination = defineServiceContract('Hold');
  const hold = makeServiceContractRelease(destination, emptyContract);
  const branch = { contract: hold, payload: () => Effect.succeed({}) };
  const release = { version: 1, models: {} } as const;
  it('keeps the original release spec stable after composition', () => {
    const originalBook = makeServiceContractRelease(book, emptyContract);
    const original = makeServiceRelease(reservations, {
      version: 1,
      models: folderModels,
      system: { Book: originalBook },
    });
    const expected = makeReleaseSpec(original);
    const successor = upgradeServiceContractRelease(originalBook, {
      version: 2,
    });
    const upgraded = makeServiceRelease(reservations, {
      version: 2,
      rebuildFrom: original,
      models: folderModels,
      system: { Book: successor },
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
      service: { name: 'reservations', version: 1, system: { Book: 1 } },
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
  const Book = makeServiceContractRelease(book, {
    ...emptyContract,
    operations: { reserve, other },
  });
  const sourceRelease = makeServiceRelease(reservations, {
    ...release,
    system: { Book },
  });

  it('preserves operation keys even when portable destinations are identical', () => {
    const swapped = makeServiceContractRelease(book, {
      ...emptyContract,
      operations: { reserve: other, other: reserve },
    });
    const second = makeServiceRelease(reservations, {
      ...release,
      system: { Book: swapped },
    });
    expect(makeContractSpec(Book)).toEqual(makeContractSpec(swapped));
    expect(
      makeReleaseSpec(sourceRelease).contracts.Book?.[1]?.commandOperations
        .reserve?.destinationName,
    ).toBe('inventory');
    expect(
      makeReleaseSpec(second).contracts.Book?.[1]?.commandOperations.reserve
        ?.destinationName,
    ).toBe('files');
  });
  it.effect.each([
    {
      field: 'destination',
      changed: { destination: { service: inventory, version: 1 } },
    },
    {
      field: 'contract',
      changed: {
        contract: makeServiceContractRelease(destination, emptyContract),
      },
    },
    { field: 'onSuccess', changed: { onSuccess: branch } },
    { field: 'onFailure', changed: { onFailure: branch } },
  ])('rejects a substituted operation $field at execution', ({ changed }) =>
    Effect.gen(function* () {
      const operation = yield* reserve.make({ payload: {} });
      const error = yield* Effect.flip(
        prepareCommandOperation({
          sourceRelease,
          declaration: { commandName: 'Book' },
          operation: { ...operation, ...changed },
        }),
      );
      expect(error.code).toBe('command-operation-destination-unregistered');
    }),
  );
  it('requires the destination System grant at composition', () => {
    const ungranted = makeServiceRelease(inventory, {
      ...release,
      contracts: { Hold: hold },
    });
    const granted = makeServiceRelease(files, {
      ...release,
      system: { Hold: hold },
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
      'inventory@1.Hold@1 must reference its exact claims-free ordinary contract System grant',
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

const service = { serviceName: 'files', serviceVersion: 1 } as const;
const observer = {
  ...service,
  agentName: 'observer',
  agentVersion: 1,
  db: folderDb,
  contracts: {},
  selections: { folder: folderDb.findMany(folderV1) },
} as const;
const openAgentDb = Effect.gen(function* () {
  const { db } = yield* openTestDb({});
  yield* provisionDb({ db, definition: pendingAgentWakesDbConfig.definition });
  return db;
});
const noStaging = {
  pending: [] as const,
  enqueue: () => Effect.die('unexpected staged command'),
};
const failWake = ({ failure }: { failure: unknown }) => Effect.fail(failure);
const provideIds = Effect.provideService(CuidFactory, () =>
  Effect.succeed(crypto.randomUUID()),
);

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

const secondEntry = { ...entryResource, id: 'ent_two', slug: 'second' };
const swap = [
  { ...entryResource, slug: secondEntry.slug },
  { ...secondEntry, slug: entryResource.slug },
];

describe('Agent wakes and selected rows', () => {
  it.effect('swaps unique keys without rearming a consumed wake', () =>
    Effect.gen(function* () {
      const db = yield* openAgentDb;
      const processed: string[] = [];
      const agent = makeServiceAgentRelease({
        ...observer,
        db: graphDb,
        selections: {
          folder: graphDb.findMany(folderV1),
          entry: graphDb.findMany(entryV1),
        },
        wakeRules: {
          expiry: {
            selection: 'entry',
            wakeAt: ({ row }) => row.updatedAt.getTime(),
            onWake: {
              program: ({ db, resourceId }) =>
                Effect.sync(() => {
                  const entry = db.query.entry
                    .findFirst({ where: { id: resourceId } })
                    .sync();
                  processed.push(entry!.slug);
                }),
              onFailure: failWake,
            },
          },
        },
      });
      const view = makeAgentViewMaterialization(agent, {});
      const at = updatedAt.getTime();
      yield* makeTx('installAndConsumeFirst')(function* (tx) {
        view.install(tx, [entryResource, secondEntry]);
        const wake = { ruleName: 'expiry', resourceId: entryResource.id, at };
        yield* view.consumeWake(tx, wake, noStaging);
      })(db);
      yield* makeTx('swapSelectedSlugs')(function* (tx) {
        view.applyDelta(tx, { upserted: swap, deleted: [] });
      })(db);
      const due = view.dueWakes(db, at);
      expect(due).toEqual([
        { ruleName: 'expiry', resourceId: secondEntry.id, at },
      ]);
      yield* makeTx('consumeSecond')(function* (tx) {
        yield* view.consumeWake(tx, due[0]!, noStaging);
      })(db);
      expect(processed).toEqual(['first', 'first']);
    }),
  );

  it.effect(
    'keeps a conflicting pending create while the next Agent wake stages new work',
    () =>
      Effect.gen(function* () {
        const db = yield* openAgentDb;
        const createFolder = makeServiceContractRelease(
          defineServiceContract('createFolder'),
          {
            version: 1,
            payload: { id: primitives.id({ abbreviation: 'fld' }) },
            operations: { create: folderV1.operations.create },
            program: ({ operations, payload }) =>
              operations.create({
                resourceId: payload.id,
                attributes: { label: 'pending' },
              }),
          },
        );
        const ref = makeAgentCommandRef<typeof createFolder>('createFolder', 1);
        const agent = makeServiceAgentRelease({
          ...observer,
          contracts: { createFolder: ref },
          wakeRules: {
            next: {
              selection: 'folder',
              wakeAt: () => 1,
              onWake: {
                program: ({ stageCommand, db }) =>
                  Effect.gen(function* () {
                    expect(db.query.folder.findFirst().sync()?.label).toBe(
                      folderRow.label,
                    );
                    const conflict = yield* Effect.flip(
                      stageCommand(ref, { id: folderRow.id }),
                    );
                    expect(conflict).toMatchObject({
                      code: 'operation-unique-conflict',
                    });
                    yield* stageCommand(ref, { id: 'fld_next' });
                  }),
                onFailure: failWake,
              },
            },
          },
        });
        const view = makeAgentViewMaterialization(agent, { createFolder });
        const pending: IAgentStagedCommand[] = [
          {
            commandName: 'createFolder',
            contractVersion: 1,
            payload: JSON.stringify({ id: folderRow.id }),
            appliedAt: 0,
          },
        ];
        yield* makeTx('consumeAfterConfirmedCreate')(function* (tx) {
          view.install(tx, [folderResource]);
          yield* view.consumeWake(
            tx,
            { ruleName: 'next', resourceId: folderRow.id, at: 1 },
            {
              pending,
              enqueue: (_tx, stage) =>
                Effect.sync(() => {
                  pending.push(stage);
                }),
            },
          );
        })(db);
        expect(pending.map(stage => JSON.parse(stage.payload))).toEqual([
          { id: folderRow.id },
          { id: 'fld_next' },
        ]);
        expect(view.dueWakes(db, 1)).toEqual([]);
      }),
  );

  it.effect('rolls back failed Agent stages before recovery', () =>
    Effect.gen(function* () {
      const db = yield* openAgentDb;
      const requestedEvaluations: number[] = [];
      const renameFolder = makeServiceContractRelease(
        defineServiceContract('renameFolder'),
        {
          version: 1,
          result: Schema.String,
          payload: { label: primitives.text() },
          operations: { update: folderV1.operations.update },
          program: ({ payload, operations }) =>
            Effect.gen(function* () {
              if (payload.label === 'requested') {
                requestedEvaluations.push(yield* Clock.currentTimeMillis);
              }
              yield* operations.update({
                resourceId: folderRow.id,
                attributes: { label: payload.label },
              });
              return payload.label;
            }),
        },
      );
      const ref = makeAgentCommandRef<typeof renameFolder>('renameFolder', 1);
      const other = makeAgentCommandRef<typeof renameFolder>('renameFolder', 1);
      let recover = false;
      let firedWhileHidden = false;
      const agent = makeServiceAgentRelease({
        ...observer,
        contracts: { renameFolder: ref },
        selections: {
          folder: folderDb.findMany(folderV1, {
            where: { label: { ne: 'hidden' } },
          }),
        },
        wakeRules: {
          notify: {
            selection: 'folder',
            wakeAt: () => 1,
            onWake: {
              program: ({ db, stageCommand }) =>
                Effect.gen(function* () {
                  const refusal = yield* Effect.flip(
                    stageCommand(other, { label: 'ungranted' }),
                  );
                  expect(refusal).toMatchObject({
                    code: 'agent-command-not-granted',
                  });
                  expect(db.query.folder.findFirst().sync()?.label).toBe(
                    folderRow.label,
                  );
                  const result = yield* stageCommand(ref, {
                    label: 'requested',
                  });
                  expect(result).toBe('requested');
                  expect(db.query.folder.findFirst().sync()?.label).toBe(
                    'requested',
                  );
                }),
              onFailure: failWake,
            },
          },
          hide: {
            selection: 'folder',
            wakeAt: () => 2,
            onWake: {
              program: ({ db, stageCommand }) =>
                Effect.gen(function* () {
                  expect(db.query.folder.findFirst().sync()?.label).toBe(
                    'requested',
                  );
                  yield* stageCommand(ref, { label: 'hidden' });
                  expect(db.query.folder.findFirst().sync()).toBeUndefined();
                  const refusal = yield* Effect.flip(
                    stageCommand(ref, { label: 'must refuse' }),
                  );
                  expect(refusal).toMatchObject({
                    code: 'operation-row-not-found',
                  });
                  yield* Effect.fail('roll back hide');
                }),
              onFailure: ({ db, stageCommand, failure }) =>
                Effect.gen(function* () {
                  expect(Cause.isCause(failure) && Cause.squash(failure)).toBe(
                    'roll back hide',
                  );
                  expect(db.query.folder.findFirst().sync()?.label).toBe(
                    'requested',
                  );
                  if (!recover) return yield* Effect.fail('retry');
                  yield* stageCommand(ref, { label: 'hidden' });
                }),
            },
          },
          observe: {
            selection: 'folder',
            wakeAt: () => 3,
            onWake: {
              program: ({ db, resourceId }) =>
                Effect.sync(() => {
                  expect(resourceId).toBe(folderRow.id);
                  expect(db.query.folder.findFirst().sync()).toBeUndefined();
                  firedWhileHidden = true;
                }),
              onFailure: failWake,
            },
          },
        },
      });
      const view = makeAgentViewMaterialization(agent, { renameFolder });
      yield* makeTx('installSelectedFolder')(function* (tx) {
        view.install(tx, [folderResource]);
      })(db);
      const pending: IAgentStagedCommand[] = [];
      const consume = makeTx('fireFolderWake')(function* (
        tx,
        occurrence: { ruleName: string; resourceId: string; at: number },
      ) {
        yield* view.consumeWake(tx, occurrence, {
          pending,
          enqueue: (_tx, stage) =>
            Effect.sync(() => {
              pending.push(stage);
            }),
        });
      });
      const [notify, hide, observe] = view.dueWakes(db, 3);
      yield* consume(db, notify!);
      expect(pending).toHaveLength(1);
      yield* TestClock.adjust('1 second');
      expect(yield* Effect.flip(consume(db, hide!))).toBe('retry');
      expect(view.dueWakes(db, 3)).toEqual([hide, observe]);
      expect(pending).toHaveLength(1);
      recover = true;
      yield* consume(db, hide!);
      expect(pending.map(stage => JSON.parse(stage.payload).label)).toEqual([
        'requested',
        'hidden',
      ]);
      yield* consume(db, observe!);
      expect(firedWhileHidden).toBe(true);
      expect(new Set(requestedEvaluations)).toEqual(
        new Set([pending[0]!.appliedAt]),
      );
      expect(view.dueWakes(db, 3)).toEqual([]);
    }),
  );

  it.effect('retains a staged command across a later wake failure', () =>
    Effect.gen(function* () {
      const openFolder = makeServiceContractRelease(
        defineServiceContract('openFolder'),
        {
          version: 1,
          payload: {},
          operations: { create: folderV1.operations.create },
          program: ({ operations }) =>
            operations
              .create({
                resourceId: folderRow.id,
                attributes: { label: 'open' },
              })
              .pipe(Effect.asVoid),
        },
      );
      let evaluations = 0;
      const recordDate = makeServiceContractRelease(
        defineServiceContract('recordDate'),
        {
          version: 1,
          payload: { at: primitives.json({ schema: Schema.DateFromString }) },
          program: ({ kind }) =>
            Effect.sync(() => {
              if (kind === 'agent') evaluations++;
            }),
        },
      );
      const extendRecordDate = makeServiceContractExtension(recordDate, {
        models: {},
        operations: { update: folderV1.operations.update },
        program: ({ payload, operations }) =>
          Effect.gen(function* () {
            yield* operations.update({
              resourceId: folderRow.id,
              attributes: { label: payload.at.toISOString() },
            });
          }),
      });
      const granted = makeAgentCommandRef<typeof recordDate>('recordDate', 1);
      let failLaterWake = true;
      const agent = makeServiceAgentRelease({
        ...observer,
        agentName: 'clock',
        contracts: { recordDate: granted },
        wakeRules: {
          record: {
            selection: 'folder',
            wakeAt: ({ row }) => (row.label === 'open' ? 0 : null),
            onWake: {
              program: ({ stageCommand }) =>
                stageCommand(granted, { at: updatedAt }).pipe(Effect.asVoid),
              onFailure: failWake,
            },
          },
          verify: {
            selection: 'folder',
            wakeAt: () => 0,
            onWake: {
              program: () =>
                failLaterWake ? Effect.fail('verify failed') : Effect.void,
              onFailure: failWake,
            },
          },
        },
      });
      const owner = makeServiceRelease(files, {
        version: 1,
        models: folderModels,
        extensions: { recordDate: extendRecordDate },
        contracts: { recordDate },
        system: { openFolder },
      });
      const system = makeSystem({
        name: 'dated-agent',
        aggregates: {},
        services: {
          files: { releases: { 1: owner }, agents: { clock: agent } },
        },
      });
      const harness = yield* makeSystemHarness({ system });
      yield* harness.push({
        kind: 'system',
        id: 'cmd_open',
        commandName: 'openFolder',
        contractVersion: 1,
        ...service,
        payload: {},
      });
      expect(yield* Effect.flip(harness.flush())).toMatchObject({
        code: 'system-harness-execution-failed',
        cause: expect.stringContaining('verify failed'),
      });
      const evaluationsBeforeRetry = evaluations;
      expect(evaluationsBeforeRetry).toBeGreaterThan(0);
      failLaterWake = false;
      yield* harness.flush();
      yield* harness.flush();
      expect(evaluations).toBe(evaluationsBeforeRetry + 1);
      const row = yield* harness.systemApi.executeServiceQuery({
        ...service,
        query: folderDb.findFirst(folderV1),
      });
      expect(row?.label).toBe(updatedAt.toISOString());
    }).pipe(provideIds),
  );

  it.effect('resumes Agent confirmation before admitting later commands', () =>
    Effect.gen(function* () {
      const ownerExecutions: string[] = [];
      const writeFolder = makeServiceContractRelease(
        defineServiceContract('writeFolder'),
        {
          version: 1,
          payload: { label: primitives.text() },
          result: Schema.String,
          operations: {
            create: folderV1.operations.create,
            update: folderV1.operations.update,
          },
          program: ({ payload, operations }) =>
            Effect.gen(function* () {
              ownerExecutions.push(payload.label);
              const values = {
                resourceId: folderRow.id,
                attributes: { label: payload.label },
              };
              if (payload.label === 'first') yield* operations.create(values);
              else yield* operations.update(values);
              return payload.label;
            }),
        },
      );
      const firstConfirmed: string[] = [];
      const secondConfirmed: string[] = [];
      let failSecond = true;
      const watch = <NAME extends string>(name: NAME, observed: string[]) =>
        makeServiceAgentRelease({
          ...observer,
          agentName: name,
          wakeRules: {
            record: {
              selection: 'folder',
              wakeAt: ({ row }) => {
                observed.push(row.label);
                if (name === 'second-observer' && failSecond) {
                  throw new Error('simulated deadline failure');
                }
                return null;
              },
              onWake: {
                program: () => Effect.void,
                onFailure: failWake,
              },
            },
          },
        });
      const owner = makeServiceRelease(files, {
        version: 1,
        models: folderModels,
        system: { writeFolder },
      });
      const system = makeSystem({
        name: 'confirm-in-order',
        aggregates: {},
        services: {
          files: {
            releases: { 1: owner },
            agents: {
              'first-observer': watch('first-observer', firstConfirmed),
              'second-observer': watch('second-observer', secondConfirmed),
            },
          },
        },
      });
      const harness = yield* makeSystemHarness({ system });
      const command = {
        ...service,
        kind: 'system',
        commandName: 'writeFolder',
        contractVersion: 1,
      } as const;
      const first = {
        ...command,
        id: 'cmd_first' as const,
        payload: { label: 'first' },
      };
      const later = {
        ...command,
        id: 'cmd_later' as const,
        payload: { label: 'later' },
      };
      for (const input of [first, later, first]) {
        const exit = yield* Effect.exit(harness.push(input));
        expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toMatchObject({
          message:
            'Invalid wake deadline for record on fld_one: Error: simulated deadline failure',
        });
      }
      expect(ownerExecutions).toEqual(['first']);
      failSecond = false;
      yield* harness.flush();
      expect(firstConfirmed).toEqual(['first']);
      expect(secondConfirmed).toEqual(['first', 'first', 'first', 'first']);
      expect(yield* harness.push(first)).toBe('first');
      expect(yield* harness.push(later)).toBe('later');
      expect(ownerExecutions).toEqual(['first', 'later']);
      expect(firstConfirmed.slice(-2)).toEqual(['first', 'later']);
      expect(secondConfirmed.slice(-2)).toEqual(['first', 'later']);
    }).pipe(provideIds),
  );

  it.effect('swaps unique keys while retaining related rows', () =>
    Effect.gen(function* () {
      const { db } = yield* openGraph();
      expect(db.all(sql`PRAGMA foreign_key_list(entry)`)).toEqual([
        expect.objectContaining({ table: 'folder', on_delete: 'NO ACTION' }),
      ]);
      const other = { ...entryResource, id: 'ent_other', slug: 'untouched' };
      const removed = { ...entryResource, id: 'ent_removed', slug: 'removed' };
      const initial = { upserted: [secondEntry, other, removed], deleted: [] };
      yield* makeTx('installRows')(function* (tx) {
        yield* applySelectedResourcesTx({ tx, models, delta: initial });
      })(db);
      const renamed = { ...folderResource, label: 'Updated' };
      const delta = makeSelectedResourceDelta({
        before: [folderResource, entryResource, secondEntry, other, removed],
        after: [renamed, ...swap, { ...other }],
      });
      expect(delta).toEqual({
        upserted: [renamed, ...swap],
        deleted: [{ modelName: 'entry', id: removed.id }],
      });
      yield* makeTx('swapRows')(function* (tx) {
        yield* applySelectedResourcesTx({ tx, models, delta });
      })(db);
      expect(db.query.folder.findFirst().sync()?.label).toBe('Updated');
      const rows = db.query.entry.findMany({}).sync();
      expect(rows.map(row => [row.id, row.slug]).sort()).toEqual([
        ['ent_one', 'second'],
        ['ent_other', 'untouched'],
        ['ent_two', 'first'],
      ]);
    }),
  );

  it.effect('reschedules wakes from selected relations', () =>
    Effect.gen(function* () {
      const { db: ownerDb } = yield* openGraph();
      const agentDb = yield* openAgentDb;
      const relation = {
        where: { id: folderRow.id },
        with: { entries: true },
      } as const;
      let retainedRead: (() => unknown) | undefined;
      const agent = makeServiceAgentRelease({
        ...observer,
        db: graphDb,
        selections: {
          folder: graphDb.findMany(folderV1),
          entry: graphDb.findMany(entryV1, {
            where: { id: { ne: 'ent_hidden' }, folder: true },
            orderBy: { slug: 'asc' },
            offset: 1,
            limit: 1,
          }),
        },
        wakeRules: {
          expiry: {
            selection: 'folder',
            wakeAt: ({ row, db }) => {
              retainedRead = db.query.entry.findMany().sync;
              expect(row.id).toBe(folderRow.id);
              const folder = db.query.folder.findFirst(relation).sync();
              return folder?.entries[0]?.updatedAt.getTime() ?? null;
            },
            onWake: {
              program: ({ db, resourceId }) =>
                Effect.sync(() => {
                  expect(resourceId).toBe(folderRow.id);
                  const folder = db.query.folder.findFirst(relation).sync();
                  expect(folder?.entries.map(entry => entry.id)).toEqual([
                    'ent_selected',
                  ]);
                }),
              onFailure: failWake,
            },
          },
        },
      });
      const selected = () =>
        getGraph({
          db: ownerDb,
          models,
          selections: agent.selections,
          identity: {},
        });
      const view = makeAgentViewMaterialization(agent, {});
      const initial = selected();
      expect(initial.map(row => row.id)).toEqual(['fld_one']);
      yield* makeTx('installSelectedRows')(function* (tx) {
        view.install(tx, initial);
      })(agentDb);
      expect(retainedRead).toThrow('Agent wakeAt database is closed');
      const hidden = yield* entryV1.table.encodeRow({
        ...entryRow,
        id: 'ent_hidden',
        slug: 'hidden',
      });
      ownerDb.insert(entryV1.drizzleSchema).values(hidden).run();
      expect(selected()).toEqual(initial);

      const at = updatedAt.getTime();
      expect(view.dueWakes(agentDb, at)).toEqual([]);
      const visible = yield* entryV1.table.encodeRow({
        ...entryRow,
        id: 'ent_selected',
        slug: 'selected',
      });
      ownerDb.insert(entryV1.drizzleSchema).values(visible).run();
      const afterSelected = selected();
      expect(afterSelected.map(row => row.id).sort()).toEqual([
        'ent_selected',
        'fld_one',
      ]);
      const child = afterSelected.find(row => row.modelName === 'entry')!;
      yield* makeTx('applyAfterSelectedEntry')(function* (tx) {
        view.applyDelta(tx, { upserted: [child], deleted: [] });
      })(agentDb);
      const occurrence = { ruleName: 'expiry', resourceId: 'fld_one', at };
      expect(view.dueWakes(agentDb, at)).toEqual([occurrence]);
      yield* makeTx('reconcileChildChanges')(function* (tx) {
        const moved = { ...child, updatedAt: new Date(at + 123) };
        view.applyDelta(tx, { upserted: [moved], deleted: [] });
        expect(view.dueWakes(tx, at)).toEqual([]);
        yield* view.consumeWake(tx, occurrence, noStaging);
        expect(view.dueWakes(tx, at + 123)).toEqual([
          { ...occurrence, at: at + 123 },
        ]);
        view.applyDelta(tx, { upserted: [child], deleted: [] });
        yield* view.consumeWake(tx, occurrence, noStaging);
        view.applyDelta(tx, {
          upserted: [{ ...child, slug: 'renamed' }],
          deleted: [],
        });
        expect(view.dueWakes(tx, at)).toEqual([]);
        view.applyDelta(tx, { upserted: [], deleted: [child] });
        view.applyDelta(tx, { upserted: [child], deleted: [] });
        expect(view.dueWakes(tx, at)).toEqual([occurrence]);
      })(agentDb);
    }),
  );

  it.effect(
    'keeps a visible child ID when its folder is filtered out or unexposed',
    () =>
      Effect.gen(function* () {
        const child = makeModelVersion(
          defineModel({ name: 'child', abbreviation: 'fld' }),
          { version: 1, attributes: { folderId }, indexes: [] },
        );
        const models = { ...folderModels, child };
        const { db } = yield* openTestDb(models);
        db.insert(folderV1.drizzleSchema)
          .values(yield* folderV1.table.encodeRow(folderRow))
          .run();
        db.insert(child.drizzleSchema)
          .values(
            yield* child.table.encodeRow({
              id: folderRow.id,
              folderId: folderRow.id,
              createdAt,
              updatedAt,
            }),
          )
          .run();
        const graph = makeQueryDbVersion({ models });
        const selection = {
          db,
          models,
          exposedModels: models,
        };
        const rows = graph.findMany(child);
        const all = captureSelections(graph, {
          folder: graph.findMany(folderV1),
          child: rows,
        });
        const resources = yield* readSelectedResources({
          ...selection,
          selections: all,
        });
        expect(resources.map(({ modelName, id }) => [modelName, id])).toEqual([
          ['folder', folderRow.id],
          ['child', folderRow.id],
        ]);
        const selections = captureSelections(graph, {
          folder: graph.findMany(folderV1, { where: { label: 'excluded' } }),
          child: rows,
        });
        const filtered = yield* readSelectedResources({
          ...selection,
          selections,
        });
        expect(filtered).toEqual([resources[1]]);
        expect(filtered[0]?.folderId).toBe(folderRow.id);
        const childOnly = yield* readSelectedResources({
          ...selection,
          exposedModels: { child },
          selections: captureSelections(graph, { child: rows }),
        });
        expect(childOnly).toEqual(filtered);
      }),
  );
});

describe('Actor and Agent selections', () => {
  const db = graphDb;
  const folder = db.findMany(folderV1, { where: { entries: true } });
  const observerDb = { ...observer, db };
  it('requires the exact registered model even with matching name and version', () => {
    const copy = makeModelVersion(
      { name: 'folder', abbreviation: 'fld' },
      { version: 1, attributes: folderV1.attributes, indexes: [] },
    );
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
    expect(() =>
      makeServiceAgentRelease({
        ...observerDb,
        // @ts-expect-error Agents require complete findMany rows too.
        selections: { folder: read },
      }),
    ).toThrow('Invalid query selection folder');
  });
  it('refuses a selection from another database with the same model', () => {
    expect(() => captureSelections(db, observer.selections)).toThrow(
      'Selection folder must query its query database model',
    );
  });
  it('rejects cyclic Agent dependencies', () => {
    const entry = db.findMany(entryV1, { where: { folder: true } });
    expect(() =>
      makeServiceAgentRelease({ ...observerDb, selections: { folder, entry } }),
    ).toThrow('Cyclic Agent selection dependency at folder');
  });
  it('requires every Agent view model', () => {
    expect(() =>
      makeServiceAgentRelease({ ...observerDb, selections: { folder } }),
    ).toThrow('Agent view model entry requires a selection');
  });
  it('checks named wake rules against the Agent view', () => {
    const rule = {
      selection: 'folder' as const,
      wakeAt: () => null,
      onWake: { program: () => Effect.void, onFailure: failWake },
    };
    const props = { ...observer, wakeRules: { first: rule, second: rule } };
    expect(Object.keys(makeServiceAgentRelease(props).wakeRules)).toEqual([
      'first',
      'second',
    ]);
    Reflect.set(rule, 'selection', 'unknown');
    expect(() => makeServiceAgentRelease(props)).toThrow(
      'Agent wake first references undeclared selection unknown',
    );
  });
  it('rejects a nested Agent RAW predicate without evaluating its callback', () => {
    let calls = 0;
    const selection = db.findMany(folderV1, {
      where: {
        entries: {
          RAW: (row, { eq }) => {
            calls += 1;
            return eq(row.slug, 'first');
          },
        },
      },
    });
    expect(() =>
      makeServiceAgentRelease({
        ...observer,
        db,
        // @ts-expect-error Exercise Agent capture of an invalid JavaScript RAW predicate.
        selections: {
          folder: selection,
          entry: db.findMany(entryV1),
        },
      }),
    ).toThrow('Unknown read filter entry.RAW');
    expect(calls).toBe(0);
  });

  it('rejects an Agent relation predicate on a field omitted from its view', () => {
    const visibleEntry = makeLimitedModelVersion(entryModel, {
      version: 1,
      attributes: { folderId },
      indexes: [],
    });
    const db = makeQueryDbVersion({
      models: { folder: folderV1, entry: visibleEntry },
    });
    const entries = {};
    Reflect.set(entries, 'slug', { eq: 'first' });
    expect(() =>
      makeServiceAgentRelease({
        ...observer,
        db,
        selections: {
          folder: db.findMany(folderV1, { where: { entries } }),
          entry: db.findMany(visibleEntry),
        },
      }),
    ).toThrow('Unknown selection filter entry.slug');
  });
});

describe('Agent grants', () => {
  const readFolder = makeServiceContractRelease(
    defineServiceContract('readFolder'),
    {
      ...emptyContract,
      models: { folder: { model: folderV1, fields: ['label'] } },
    },
  );
  const writeFolder = makeServiceContractRelease(
    defineServiceContract('writeFolder'),
    {
      ...emptyContract,
      operations: { rename: folderV1.operations.update },
    },
  );
  const owner = makeServiceRelease(files, {
    version: 1,
    models: folderModels,
    contracts: { readFolder, writeFolder },
  });
  const limited = makeLimitedModelVersion(folder, {
    version: 1,
    attributes: {},
    indexes: [],
  });
  const db = makeQueryDbVersion({ models: { folder: limited } });
  const read = makeAgentCommandRef<typeof readFolder>('readFolder', 1);
  const write = makeAgentCommandRef<typeof writeFolder>('writeFolder', 1);
  it.each([
    {
      contracts: { readFolder: read },
      reason: 'read field folder.label is incompatible',
    },
    {
      contracts: { writeFolder: write },
      reason: 'model folder@1 must belong to its database',
    },
  ])(
    'rejects a grant outside the Agent view: $reason',
    ({ contracts, reason }) => {
      const agent = makeServiceAgentRelease({
        ...observer,
        db,
        selections: { folder: db.findMany(limited) },
        contracts,
      });
      const services = {
        files: { releases: { 1: owner }, agents: { observer: agent } },
      };
      expect(() =>
        makeSystem({ name: 'grant-models', aggregates: {}, services }),
      ).toThrow(reason);
    },
  );
  it('requires the registered command key on the grant', () => {
    expect(() =>
      makeServiceAgentRelease({ ...observer, contracts: { other: read } }),
    ).toThrow(
      'Agent command other must reference a declared command of the same name',
    );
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
    const other = upgradeModelVersion(folderV1, { version: 2, attributes: {} });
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
    const tree = upgradeModelVersion(folderV1, {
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
    const claims = { userId: 'reader', department: 'books' };
    const authentication = {
      credentialsSchema: Schema.String,
      claimsSchema: Schema.Struct({ department: Schema.String }),
      authenticate: () => Effect.succeed(claims),
    };
    const release = (name: string) =>
      makeServiceActorRelease(
        { name: 'reader' },
        {
          version: 1,
          db,
          exposedModels: db.models,
          authentication,
          authorize: () => Effect.void,
          selections: {
            folder: db.findMany(folderV1, {
              where: { id: { eq: sql.placeholder(name) } },
            }),
          },
        },
      );
    const actor = release('userId');
    expect(Schema.is(actor.claimsSchema)(claims)).toBe(true);
    expect(Schema.is(actor.claimsSchema)({ department: 'books' })).toBe(false);
    expect(() => release('department')).toThrow(
      'selection identity field department',
    );
    const authenticationWithoutDepartment = {
      credentialsSchema: Schema.String,
      authenticate: () => Effect.succeed({ userId: 'reader' }),
    };
    expect(() =>
      updateServiceActorRelease(actor, {
        version: 2,
        authentication: authenticationWithoutDepartment,
      }),
    ).toThrow('Inherited Actor policy requires its original claim department');
    const extended = updateServiceActorRelease(actor, {
      version: 2,
      authentication: {
        ...authentication,
        claimsSchema: Schema.Struct({
          ...authentication.claimsSchema.fields,
          team: Schema.String,
        }),
        authenticate: () => Effect.succeed({ ...claims, team: 'library' }),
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
  const compatible = upgradeModelVersion(entryV1, {
    version: 2,
    attributes: {
      slug: primitives.text({ defaultValue: 'new' }),
      extra: primitives.text(),
    },
  });
  const unique = upgradeModelVersion(entryV1, {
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

      const limited = makeLimitedModelVersion(entryModel, {
        version: 1,
        attributes: { folderId, slug },
        indexes: [],
      });
      const eq = sql.placeholder('userId');
      const actor = makeServiceActorRelease(
        { name: 'reader' },
        {
          version: 1,
          db: graphDb,
          exposedModels: { ...folderModels, entry: limited },
          authentication: {
            credentialsSchema: Schema.String,
            authenticate: () => Effect.succeed({ userId: folderRow.id }),
          },
          selections: {
            folder: graphDb.findMany(folderV1, { where: { id: { eq } } }),
            entry: graphDb.findMany(entryV1, { where: { folderId: { eq } } }),
          },
        },
      );
      expect(
        Reflect.set(entry.table.shape, 'note', entryV1.table.shape.note),
      ).toBe(false);
      const reader = (userId: string) =>
        scopeContractReadDb(
          makeActorContractReadDb({ db, actor, identity: { userId } }),
          projected,
        );
      expect(
        yield* reader(folderRow.id).findMany(entry, { with: { folder: true } }),
      ).toEqual([{ ...visible, folder: parent }]);
      expect(yield* reader('fld_hidden').findMany(entry)).toEqual([]);

      const filtered = makeActorContractReadDb({
        db,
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
        identity: { userId: folderRow.id },
        actor: {
          db: entries,
          exposedModels: { entry: limited },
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
  const nullable = upgradeModelVersion(entryV1, {
    version: 4,
    attributes: { slug: primitives.text({ nullable: true }) },
  });
  const otherCodec = upgradeModelVersion(entryV1, {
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
      const many = makeServiceContractRelease(contract, {
        ...emptyContract,
        models: fields,
      });
      const one = makeServiceContractRelease(contract, {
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
    const model = makeModelVersion(folder, {
      version: 1,
      attributes: { label: primitives.text() },
      indexes: [],
    });
    const original = makeServiceContractRelease(
      defineServiceContract('readFolder'),
      { ...emptyContract, models: { folder: { model, fields: ['label'] } } },
    );
    const expected = makeContractSpec(original).models;
    Reflect.set(model.table.shape.label, 'nullable', true);
    expect(() =>
      assertReadProjection({
        ...requirement,
        projection: original.models.folder,
        model,
      }),
    ).toThrow('Contract read field folder.label is incompatible');
    const upgraded = upgradeServiceContractRelease(original, { version: 2 });
    expect(makeContractSpec(original).models).toEqual(expected);
    expect(makeContractSpec(upgraded).models).toEqual(expected);
  });
  it.effect('restricts guards to required fields', () =>
    Effect.gen(function* () {
      const { readDb } = yield* openGraph();
      const shared = makeGuard({
        models: { entry: { model: entryV1, fields: ['slug'] } },
        payload: Schema.Struct({}),
        claims: Schema.Null,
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
        claims: null,
      });
      const db = scopeContractReadDb(
        readDb,
        makeProjectedReadModels({
          entry: { model: entryV1, fields: ['folderId'] },
        }),
      );
      // @ts-expect-error The calling contract lacks the guard's required slug field.
      expect(() => shared({ db, payload: {}, claims: null })).toThrow(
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
        yield* applySelectedResourcesTx({ tx, models, delta, replace: true });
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
              models,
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
              models,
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
      const entry = makeModelVersion(entryModel, {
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
      const limited = makeLimitedModelVersion(entryModel, {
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
