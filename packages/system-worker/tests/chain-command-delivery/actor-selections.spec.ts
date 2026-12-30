import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { materializeCommandTx as materializeService } from '@zerospin/owner-release-worker/ServiceVersionRepo/materializeCommandTx';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import { afterAll } from 'vitest';

import { openMemory } from '../../../../tests/support/openTestDb.ts';
import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { authenticateAggregate } from '../../src/AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { aggregateProjectionDbConfig } from '../../src/aggregateProjection/aggregateProjectionDbConfig.ts';
import { applyEvaluatedCommandsTx as projectAggregate } from '../../src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts';
import { resolveAggregateProjectionView } from '../../src/aggregateProjection/resolveAggregateProjectionView.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx as materializeAggregate } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import { applyEvaluatedCommandsTx as projectService } from '../../src/serviceProjection/applyEvaluatedCommandsTx.ts';
import { serviceProjectionDbConfig } from '../../src/serviceProjection/serviceProjectionDbConfig.ts';
import { organizationV1 } from '../declarations/models/organizationV1.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';

import { accountV1 as account } from './actor-selections/accountV1.ts';
import { hostingV1 as hosting } from './actor-selections/hostingV1.ts';
import { organizationExportV1 } from './actor-selections/organizationExportV1.ts';
import { repositorySession } from './actor-selections/repositorySession.ts';

const aggregateModels: IAnyModels = account.models;
const serviceModels: IAnyModels = hosting.models;
const serviceAddress = { serviceName: 'hosting', serviceVersion: 1 };
const system = makeSystem({
  services: { hosting: { releases: { 1: hosting } } },
  name: 'actor-selections',
  aggregates: { account: { releases: { 1: account } } },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());
const runtime = Layer.effectContext(managedRuntime.contextEffect);
const aggregateAddress = {
  aggregateId: 'acc_one',
  aggregateName: 'account',
  aggregateVersion: 1,
};
const openAggregate = openHarnessDb(
  makeResourceDbConfig({
    models: aggregateModels,
    otherTables: aggregateVersionRepoDbConfig.tables,
  }),
);
const aggregateExecution = {
  key: { ...aggregateAddress, systemId: system.name },
  aggregateRelease: account,
  mode: 'original',
  commitWithRecovery: identity,
} as const;
const openService = openHarnessDb(
  makeResourceDbConfig({
    models: serviceModels,
    otherTables: serviceVersionRepoDbConfig.tables,
  }),
);
const serviceExecution = {
  key: { ...serviceAddress, systemId: system.name },
  serviceRelease: hosting,
  mode: 'original',
  commitWithRecovery: identity,
} as const;
const original = {
  kind: 'actor',
  actorVersion: 1,
  actorName: 'editor',
  origin: 'direct',
  claims: { identity: { userId: 'alice' }, claims: {} },
  actorAccess: { _tag: 'Authorized', access: {} },
  commandName: 'edit',
  contractVersion: 1,
  outcome: null,
} as const;
const seed = Effect.fn('seedRepositories')(function* (props: {
  db: IDb;
  admin: string;
}) {
  const { db, admin } = props;
  const timestamps = { createdAt: new Date(0), updatedAt: new Date(0) };
  db.insert(organizationV1.drizzleSchema)
    .values(
      yield* organizationV1.table.encodeRow({
        id: 'org_source',
        admin,
        accepts: false,
        ...timestamps,
      }),
    )
    .run();
  db.insert(organizationV1.drizzleSchema)
    .values(
      yield* organizationV1.table.encodeRow({
        id: 'org_destination',
        admin: 'bob',
        accepts: true,
        ...timestamps,
      }),
    )
    .run();
  db.insert(repositoryV1.drizzleSchema)
    .values(
      yield* repositoryV1.table.encodeRow({
        id: 'rep_one',
        ownerId: 'org_source',
        name: 'first',
        ...timestamps,
      }),
    )
    .run();
});
describe('Actor selections during command execution', () => {
  it.effect(
    'Aggregate Actor writes give identical public refusals for hidden and absent rows',
    () =>
      Effect.gen(function* () {
        const results = [];
        for (const hidden of [false, true]) {
          const db = yield* openAggregate;
          if (hidden) yield* seed({ db, admin: 'bob' });
          const command = yield* materializeAggregate(db, {
            ...aggregateExecution,
            row: {
              ...original,
              ...aggregateAddress,
              id: 'cmd_update',
              aggregateIndex: 1,
              payload: JSON.stringify({ action: 'update' }),
            },
          });
          expect(command?.outcome).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'operation-row-not-found' },
          });
          expect(command?.operations).toEqual([]);
          results.push(command?.outcome);
          expect(
            db.select().from(repositoryV1.drizzleSchema).all(),
          ).toMatchObject(hidden ? [{ name: 'first' }] : []);
        }
        expect(results[1]).toEqual(results[0]);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'Service Actor writes give identical public refusals for hidden and absent rows',
    () =>
      Effect.gen(function* () {
        const results = [];
        for (const hidden of [false, true]) {
          const db = yield* openService;
          if (hidden) yield* seed({ db, admin: 'bob' });
          const command = yield* materializeService(db, {
            ...serviceExecution,
            row: {
              ...original,
              ...serviceAddress,
              id: 'cmd_update',
              serviceIndex: 1,
              payload: JSON.stringify({ action: 'update' }),
            },
          });
          expect(command?.outcome).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'operation-row-not-found' },
          });
          expect(command?.operations).toEqual([]);
          results.push(command?.outcome);
          expect(
            db.select().from(repositoryV1.drizzleSchema).all(),
          ).toMatchObject(hidden ? [{ name: 'first' }] : []);
        }
        expect(results[1]).toEqual(results[0]);
      }).pipe(Effect.provide(runtime)),
  );

  const sequence = [
    { action: 'move', success: false },
    { action: 'create', success: false },
    { action: 'roundTrip', success: true },
    { action: 'loseAccess', success: true },
    { action: 'regainAndEdit', success: false },
    { action: 'delete', success: false },
    { action: 'move', success: false },
  ] as const;
  it.effect(
    'Aggregate checks only the original and surviving written rows across the complete shared batch',
    () =>
      Effect.gen(function* () {
        const { schema } = aggregateVersionRepoDbConfig;
        const db = yield* openAggregate;
        yield* seed({ db, admin: 'alice' });
        for (const [index, { action, success }] of sequence.entries()) {
          const command = yield* materializeAggregate(db, {
            ...aggregateExecution,
            row: {
              ...original,
              ...aggregateAddress,
              id: `cmd_${index}`,
              aggregateIndex: index + 1,
              payload: JSON.stringify({ action }),
            },
          });
          expect(
            db.select().from(schema.materializationHead).get()?.aggregateIndex,
          ).toBe(index + 1);
          if (success) {
            expect(command?.outcome._tag, action).toBe('Success');
            expect(command?.operations[0]?.operationName).toBe('command');
          } else {
            expect(command?.outcome, action).toMatchObject({
              _tag: 'Failure',
              failure: { code: 'operation-row-not-found' },
            });
            expect(command?.operations).toEqual([]);
          }
          expect(
            db.select().from(repositoryV1.drizzleSchema).all(),
          ).toMatchObject([
            {
              id: 'rep_one',
              ownerId: 'org_source',
              name: index < 2 ? 'first' : 'edited',
            },
          ]);
        }
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'Service checks only the original and surviving written rows across the complete shared batch',
    () =>
      Effect.gen(function* () {
        const { schema } = serviceVersionRepoDbConfig;
        const db = yield* openService;
        yield* seed({ db, admin: 'alice' });
        for (const [index, { action, success }] of sequence.entries()) {
          const command = yield* materializeService(db, {
            ...serviceExecution,
            row: {
              ...original,
              ...serviceAddress,
              id: `cmd_${index}`,
              serviceIndex: index + 1,
              payload: JSON.stringify({ action }),
            },
          });
          expect(
            db.select().from(schema.materializationHead).get()?.serviceIndex,
          ).toBe(index + 1);
          if (success) {
            expect(command?.outcome._tag, action).toBe('Success');
            expect(command?.operations[0]?.operationName).toBe('command');
          } else {
            expect(command?.outcome, action).toMatchObject({
              _tag: 'Failure',
              failure: { code: 'operation-row-not-found' },
            });
            expect(command?.operations).toEqual([]);
          }
          expect(
            db.select().from(repositoryV1.drizzleSchema).all(),
          ).toMatchObject([
            {
              id: 'rep_one',
              ownerId: 'org_source',
              name: index < 2 ? 'first' : 'edited',
            },
          ]);
        }
      }).pipe(Effect.provide(runtime)),
  );

  const direct = {
    kind: 'actor',
    origin: 'direct',
    actorName: 'member',
    actorVersion: 1,
    commandName: 'transfer',
    contractVersion: 1,
  } as const;
  const allowed = {
    destination: 'org_destination',
    name: 'edited',
    fail: false,
  };
  const organizationExport = {
    ...direct,
    ...serviceAddress,
    commandName: 'exportOrganizations',
    id: 'cmd_private',
    claims: { identity: { userId: 'alice' }, claims: {} },
  } as const;
  it.effect(
    'Service direct-only export records only selected private organizations',
    () =>
      Effect.gen(function* () {
        const db = yield* openService;
        yield* seed({ db, admin: 'alice' });
        const command = yield* materializeService(db, {
          ...serviceExecution,
          row: {
            ...organizationExport,
            actorAccess: { _tag: 'Authorized', access: {} },
            outcome: null,
            serviceIndex: 1,
            payload: JSON.stringify({
              resourceId: 'oex_private',
              requestedBy: 'alice',
            }),
          },
        });
        const organizations = [{ id: 'org_source', admin: 'alice' }];
        expect(command?.outcome).toMatchObject({
          _tag: 'Success',
          success: organizations,
        });
        const record = db
          .select()
          .from(organizationExportV1.drizzleSchema)
          .get();
        expect(
          yield* organizationExportV1.table.decodeRow(record),
        ).toMatchObject({
          id: 'oex_private',
          requestedBy: 'alice',
          organizations,
        });
      }).pipe(Effect.provide(runtime)),
  );
  it.effect(
    'A Session cannot use the private export grant through the harness',
    () =>
      Effect.gen(function* () {
        const harness = yield* makeSystemHarness({ system });
        const exit = yield* Effect.exit(
          harness.push({
            ...organizationExport,
            origin: 'session',
            payload: { resourceId: 'oex_private', requestedBy: 'alice' },
            sessionName: 'member',
            nodeId: 'node_one',
            sessionId: 'sesn_one',
            sessionIndex: 1,
            pushIndex: 1,
          }),
        );
        expect(Exit.findErrorOption(exit)).toMatchObject({
          value: { code: 'system-harness-command-forbidden' },
        });
      }),
  );
  const denials = [
    {
      reason: 'an unauthorized source',
      userId: 'bob',
      payload: allowed,
      failure: 'guard',
    },
    {
      reason: 'a closed destination',
      userId: 'alice',
      payload: { ...allowed, destination: 'org_source' },
      failure: 'guard',
    },
    {
      reason: 'a hidden final row',
      userId: 'alice',
      payload: { ...allowed, name: 'hidden' },
      failure: 'operation-row-not-found',
    },
    {
      reason: 'a failed extension move',
      userId: 'alice',
      payload: { ...allowed, fail: true },
      failure: 'operation-move-precondition-failed',
    },
  ] as const;
  const permitted = { userId: 'alice', payload: allowed, failure: null };
  const transferDelta = {
    deleted: [{ modelName: 'repository', id: 'rep_one' }],
    upserted: [],
  };
  /*
   * 1. Predict the shared rename without the private organizations.
   * 2. Replay over a refresh, then install the committed transfer.
   */
  it.effect(
    'ServiceNode keeps the repository visible until the extension move is committed',
    () =>
      Effect.gen(function* () {
        const context = yield* Effect.context<never>();
        const view = yield* Effect.acquireRelease(
          Effect.promise(() =>
            makeServiceNodeOptimisticView({
              sessionDefinition: repositorySession,
              openMemory,
              runSync: Effect.runSyncWith(context),
            }),
          ),
          view => Effect.sync(() => view.close()),
        );
        const repository = {
          modelName: 'repository',
          version: 1,
          id: 'rep_one',
          ownerId: 'org_source',
          name: 'first',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        };
        // 1 — Only the shared rename is predictable.
        view.rebuild([repository], []);
        view.append({
          kind: 'actor',
          actorName: 'member',
          actorVersion: 1,
          serviceName: 'hosting',
          commandName: 'transfer',
          contractVersion: 1,
          claims: {
            identity: { userId: 'alice' },
            identityBindings: repositorySession.identityBindings,
          },
          payload: JSON.stringify(allowed),
          sessionName: 'repositories',
          sessionId: 'sesn_member',
          sessionIndex: 1,
          id: null,
          nodeId: 'node_one',
          nodeIndex: 1,
          pushIndex: 1,
          stagingOutcome: {
            result: ['id', 'name'],
            completedAt: new Date(1).toISOString(),
          },
        });
        const predicted = [
          { ...repository, name: 'edited', updatedAt: new Date(1) },
        ];
        expect(view.snapshot()).toEqual(predicted);
        // 2 — The repository leaves the selection with the committed move.
        view.reconcile([{ upserted: [repository], deleted: [] }], new Set());
        expect(view.snapshot()).toEqual(predicted);
        expect(view.reconcile([transferDelta], new Set([1]))).toEqual(
          transferDelta,
        );
        expect(view.snapshot()).toEqual([]);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'keeps each publication when an indirect exit and re-entry cancel in one batch',
    () =>
      Effect.gen(function* () {
        const { schema, tables } = aggregateProjectionDbConfig;
        const db = yield* openHarnessDb(
          makeResourceDbConfig({
            models: aggregateModels,
            otherTables: tables,
          }),
        );
        yield* seed({ db, admin: 'alice' });
        db.insert(schema.resourceChangeIndex)
          .values({
            modelName: 'repository',
            resourceId: 'rep_one',
            lastIndex: 0,
            deleted: false,
          })
          .run();
        const input = {
          aggregateRelease: account,
          key: {
            ...aggregateExecution.key,
            identity: { userId: 'alice' },
            actorName: 'member',
            actorVersion: 1,
          },
        };
        const rows = [];
        const outcome = {
          _tag: 'Success' as const,
          success: null,
          finalizedAt: new Date(2000),
        };
        let hash = genesisDispositionChainHash();
        for (const [index, admin] of ['bob', 'alice'].entries()) {
          const aggregateIndex = index + 1;
          const id = `cmd_${aggregateIndex}` as const;
          hash = advanceDispositionChainHash({
            aggregateIndex,
            commandId: id,
            previousDispositionChainHash: hash,
            outcome,
          });
          rows.push({
            ...original,
            ...aggregateAddress,
            id,
            aggregateIndex,
            dispositionChainHash: hash,
            payload: '{}',
            outcome,
            operations: [
              {
                operationName: 'update' as const,
                modelName: 'organization',
                modelVersion: 1,
                operationIndex: 0,
                resourceId: 'org_source',
                body: JSON.stringify({ attributes: { admin } }),
              },
            ],
          });
        }
        const state = () => ({
          head: db.select().from(schema.materializationHead).get(),
          keys: db.select().from(schema.resourceChangeIndex).all(),
          organizations: db.select().from(organizationV1.drizzleSchema).all(),
          repositories: db.select().from(repositoryV1.drizzleSchema).all(),
          pending: db
            .select()
            .from(schema.exposedCommandOutbox)
            .orderBy(schema.exposedCommandOutbox.aggregateIndex)
            .all(),
        });
        const before = state();
        const badTail = yield* Effect.result(
          projectAggregate(db, {
            ...input,
            rows: [
              rows[0]!,
              {
                ...rows[1]!,
                dispositionChainHash: genesisDispositionChainHash(),
              },
            ],
          }),
        );
        expect(badTail).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'projection-disposition-chain-hash-mismatch' },
        });
        expect(state()).toEqual(before);

        const range = yield* projectAggregate(db, { ...input, rows });
        const through = { aggregateIndex: 2, dispositionChainHash: hash };
        expect(range).toEqual({
          from: {
            aggregateIndex: 0,
            dispositionChainHash: genesisDispositionChainHash(),
          },
          through,
          delta: { upserted: [], deleted: [] },
        });
        const after = state();
        expect(after.head).toMatchObject(through);
        expect(after.keys).toEqual(before.keys);
        expect(after.pending).toHaveLength(2);
        const exit = yield* tables.exposedCommandOutbox.decodeRow(
          after.pending[0]!,
        );
        const reentry = yield* tables.exposedCommandOutbox.decodeRow(
          after.pending[1]!,
        );
        expect(exit.delta).toEqual(transferDelta);
        expect(reentry.delta).toMatchObject({
          deleted: [],
          upserted: [
            {
              modelName: 'repository',
              id: 'rep_one',
              ownerId: 'org_source',
              name: 'first',
            },
          ],
        });
        expect(yield* projectAggregate(db, { ...input, rows })).toBeNull();
        const conflict = yield* Effect.result(
          projectAggregate(db, {
            ...input,
            rows: [
              {
                ...rows[1]!,
                dispositionChainHash: genesisDispositionChainHash(),
              },
            ],
          }),
        );
        expect(conflict).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'projection-disposition-chain-hash-mismatch' },
        });
        expect(state()).toEqual(after);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect.each(denials)(
    'Aggregate rejects $reason, then commits a transfer that removes the repository from the projection',
    denied =>
      Effect.gen(function* () {
        const { schema } = aggregateVersionRepoDbConfig;
        const db = yield* openAggregate;
        const projection = yield* openHarnessDb(
          makeResourceDbConfig({
            models: aggregateModels,
            otherTables: aggregateProjectionDbConfig.tables,
          }),
        );
        yield* seed({ db, admin: 'alice' });
        yield* seed({ db: projection, admin: 'alice' });
        const { key } = aggregateExecution;
        const rows = [];
        for (const [index, { userId, payload, failure }] of [
          denied,
          permitted,
        ].entries()) {
          const command = yield* materializeAggregate(db, {
            ...aggregateExecution,
            row: {
              ...direct,
              actorAccess: { _tag: 'Authorized', access: {} },
              outcome: null,
              ...aggregateAddress,
              id: `cmd_${index}`,
              aggregateIndex: index + 1,
              claims: { identity: { userId }, claims: {} },
              payload: JSON.stringify(payload),
            },
          });
          if (!command) throw new Error('Missing evaluation');
          rows.push(command);
          expect(
            db.select().from(schema.materializationHead).get()?.aggregateIndex,
          ).toBe(index + 1);
          if (failure) {
            expect(command.outcome).toMatchObject({
              _tag: 'Failure',
              failure: {
                code: failure === 'guard' ? 'aggregate-guard-failed' : failure,
              },
            });
            expect(command.operations).toEqual([]);
            expect(
              db.select().from(repositoryV1.drizzleSchema).all(),
            ).toMatchObject([{ name: 'first', ownerId: 'org_source' }]);
          } else {
            expect(command.outcome).toMatchObject({
              _tag: 'Success',
              success: ['id', 'name'],
            });
            expect(
              command.operations.map(operation => operation.operationName),
            ).toEqual(['update', 'command', 'move']);
            expect(
              db.select().from(repositoryV1.drizzleSchema).all(),
            ).toMatchObject([{ name: 'edited', ownerId: 'org_destination' }]);
          }
        }
        const range = yield* projectAggregate(projection, {
          rows,
          aggregateRelease: account,
          key: {
            ...key,
            identity: { userId: 'alice' },
            actorName: 'member',
            actorVersion: 1,
          },
        });
        expect(range).toEqual({
          from: {
            aggregateIndex: 0,
            dispositionChainHash: genesisDispositionChainHash(),
          },
          through: {
            aggregateIndex: 2,
            dispositionChainHash: rows[1]!.dispositionChainHash,
          },
          delta: transferDelta,
        });
        const outbox = aggregateProjectionDbConfig.schema.exposedCommandOutbox;
        const publication = projection
          .select()
          .from(outbox)
          .orderBy(outbox.aggregateIndex)
          .all()
          .at(-1);
        const { delta } =
          yield* aggregateProjectionDbConfig.tables.exposedCommandOutbox.decodeRow(
            publication!,
          );
        expect(delta).toEqual(transferDelta);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect.each(denials)(
    'Service rejects $reason, then commits a transfer that removes the repository from the projection',
    denied =>
      Effect.gen(function* () {
        const { schema } = serviceVersionRepoDbConfig;
        const db = yield* openService;
        const projection = yield* openHarnessDb(
          makeResourceDbConfig({
            models: serviceModels,
            otherTables: serviceProjectionDbConfig.tables,
          }),
        );
        yield* seed({ db, admin: 'alice' });
        yield* seed({ db: projection, admin: 'alice' });
        const { key } = serviceExecution;
        const rows = [];
        for (const [index, { userId, payload, failure }] of [
          denied,
          permitted,
        ].entries()) {
          const command = yield* materializeService(db, {
            ...serviceExecution,
            row: {
              ...direct,
              actorAccess: { _tag: 'Authorized', access: {} },
              outcome: null,
              ...serviceAddress,
              id: `cmd_${index}`,
              serviceIndex: index + 1,
              claims: { identity: { userId }, claims: {} },
              payload: JSON.stringify(payload),
            },
          });
          if (!command) throw new Error('Missing evaluation');
          rows.push(command);
          expect(
            db.select().from(schema.materializationHead).get()?.serviceIndex,
          ).toBe(index + 1);
          if (failure) {
            expect(command.outcome).toMatchObject({
              _tag: 'Failure',
              failure: {
                code: failure === 'guard' ? 'actor-guard-failed' : failure,
              },
            });
            expect(command.operations).toEqual([]);
            expect(
              db.select().from(repositoryV1.drizzleSchema).all(),
            ).toMatchObject([{ name: 'first', ownerId: 'org_source' }]);
          } else {
            expect(command.outcome).toMatchObject({
              _tag: 'Success',
              success: ['id', 'name'],
            });
            expect(
              command.operations.map(operation => operation.operationName),
            ).toEqual(['update', 'command', 'move']);
            expect(
              db.select().from(repositoryV1.drizzleSchema).all(),
            ).toMatchObject([{ name: 'edited', ownerId: 'org_destination' }]);
          }
        }
        yield* projectService(projection, {
          rows,
          serviceRelease: hosting,
          key: {
            ...key,
            identity: { userId: 'alice' },
            actorName: 'member',
            actorVersion: 1,
          },
        });
        const outbox = serviceProjectionDbConfig.schema.exposedCommandOutbox;
        const publication = projection
          .select()
          .from(outbox)
          .orderBy(outbox.serviceIndex)
          .all()
          .at(-1);
        const { delta } =
          yield* serviceProjectionDbConfig.tables.exposedCommandOutbox.decodeRow(
            publication!,
          );
        expect(delta).toEqual(transferDelta);
      }).pipe(Effect.provide(runtime)),
  );

  it.effect(
    'isolates employees with equal selections and resolves only the originating employee',
    () =>
      Effect.gen(function* () {
        const [alice, bob, carol] = yield* Effect.all(
          ['alice', 'bob', 'carol'].map(credentials =>
            authenticateAggregate({
              ...aggregateAddress,
              actorName: 'employee',
              actorVersion: 1,
              request: {
                aggregateId: aggregateAddress.aggregateId,
                credentials,
              },
            }),
          ),
        );
        if (!alice || !bob || !carol) expect.fail('Missing verified employee');
        expect(alice.projection).toEqual({
          organization: 'org_source',
          department: 'first',
        });
        expect(bob.projection).toEqual(alice.projection);
        expect(carol.projection).toEqual({
          organization: 'org_destination',
          department: 'first',
        });

        const db = yield* openAggregate;
        yield* seed({ db, admin: aggregateAddress.aggregateId });
        const views = yield* Effect.forEach(
          [
            alice.identity,
            bob.identity,
            carol.identity,
            { ...alice.identity, department: 'other' },
          ],
          identity =>
            Effect.gen(function* () {
              const name = yield* aggregateActorVersionRepoNameUtils.makeName({
                ...aggregateExecution.key,
                actorName: 'employee',
                actorVersion: 1,
                identity,
              });
              const key =
                yield* aggregateActorVersionRepoNameUtils.parseName(name);
              const read = yield* resolveAggregateProjectionView({
                key,
                aggregateRelease: account,
              });
              return { name, ids: (yield* read(db)).map(row => row.id) };
            }),
        );
        expect(new Set(views.map(view => view.name)).size).toBe(4);
        expect(views.map(view => view.ids)).toEqual([
          ['rep_one'],
          ['rep_one'],
          [],
          [],
        ]);

        const command = yield* materializeAggregate(db, {
          ...aggregateExecution,
          row: {
            ...direct,
            ...aggregateAddress,
            actorAccess: { _tag: 'Authorized', access: {} },
            actorName: 'employee',
            origin: 'session',
            nodeId: 'node_alice',
            sessionName: 'web',
            sessionId: 'sesn_alice',
            sessionIndex: 1,
            pushIndex: 1,
            id: 'cmd_selected',
            aggregateIndex: 1,
            outcome: null,
            claims: alice,
            payload: JSON.stringify(allowed),
          },
        });
        if (!command) expect.fail('Missing evaluation');
        for (const reader of [alice, bob, carol]) {
          const view = yield* openHarnessDb(
            makeResourceDbConfig({
              models: aggregateModels,
              otherTables: aggregateProjectionDbConfig.tables,
            }),
          );
          yield* seed({ db: view, admin: aggregateAddress.aggregateId });
          yield* projectAggregate(view, {
            rows: [command],
            aggregateRelease: account,
            key: {
              ...aggregateExecution.key,
              actorName: 'employee',
              actorVersion: 1,
              identity: reader.identity,
            },
          });
          const row = view
            .select()
            .from(aggregateProjectionDbConfig.schema.exposedCommandOutbox)
            .get();
          const { commandResolution, delta } =
            yield* aggregateProjectionDbConfig.tables.exposedCommandOutbox.decodeRow(
              row!,
            );
          expect(JSON.stringify(delta)).not.toMatch(
            /admin|employee|claims|pushIndex/,
          );
          if (reader === alice) {
            expect(commandResolution).toMatchObject({
              nodeId: 'node_alice',
              pushIndex: 1,
            });
            expect(commandResolution?.claims).toEqual({
              aggregateId: aggregateAddress.aggregateId,
              identity: alice.identity,
            });
            expect(commandResolution?.claims.identity).not.toEqual(
              bob.identity,
            );
          } else {
            expect(commandResolution).toBeNull();
          }
        }
      }).pipe(Effect.provide(runtime)),
  );
});
