import { expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { emptyTelemetryBatch, makeRpcEnvelope } from '@zerospin/logger';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { vi } from 'vitest';

import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.js';
import { AggregateActorStorage } from '../../src/AggregateActorChain/AggregateActorStorage.js';
import { aggregateProjectionDbConfig } from '../../src/aggregateProjection/aggregateProjectionDbConfig.js';
import { makeActorEnrollment } from '../../src/projection/makeActorEnrollment.js';
import { enrollActorFromImportedCheckpoint } from '../../src/resourceBranch/enrollActorFromImportedCheckpoint/enrollActorFromImportedCheckpoint.js';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.js';
import { reservationV1 } from '../declarations/models/reservationV1.js';

const dbConfig = makeResourceDbConfig({
  models: { reservation: reservationV1 },
  otherTables: aggregateProjectionDbConfig.tables,
});
const { materializationHead, exposedCommandOutbox } =
  aggregateProjectionDbConfig.schema;
const actor = { actorName: 'viewer', identity: { userId: 'alice' } };
const key = {
  ...actor,
  systemId: 'test',
  aggregateName: 'account',
  aggregateId: 'acc_one',
};
const sourceKey = { ...key, aggregateVersion: 2, actorVersion: 1 };
const checkpoint = { caughtUpThrough: 3, dispositionChainHash: 'a'.repeat(64) };
const cursor = {
  modelName: 'reservation',
  lastIndex: 2,
  resourceId: 'rsv_one',
};
const resource = JSON.stringify({
  modelName: cursor.modelName,
  version: 1,
  id: cursor.resourceId,
  expiresAt: 42,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});
async function success<A>(value: A) {
  return {
    result: { _tag: 'Success' as const, success: value },
    telemetry: emptyTelemetryBatch(),
  };
}

it.effect(
  'resumes installation and both lost enrollment replies at the final page checkpoint',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({ dbConfig });
      const history = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: actorChainDbConfig,
      });
      const chain = new AggregateActorStorage({
        db: history,
        key,
        activate: async () => {},
        commitWithRecovery: effect => effect,
        getVersionArchive: () => Effect.die('unexpected Archive'),
        getCommandArchive: () => Effect.die('unexpected Archive'),
      });
      const readPage = vi.fn((after: typeof cursor | null) =>
        success(
          after === null
            ? {
                rows: [{ ...cursor, deleted: false as const, resource }],
                checkpoint: null,
              }
            : { rows: [], checkpoint },
        ),
      );
      const insertSubscriber = vi.fn();
      const notifyReady = vi.fn(() => success(undefined));
      let loseCheckpoint = true;
      let loseEnrollment = true;
      function activate() {
        let recover!: Effect.Effect<void, unknown>;
        const enrollment = makeActorEnrollment({
          db,
          indexColumn: materializationHead.aggregateIndex,
          genesis: () => undefined,
          resources: Effect.succeed({ models: { reservation: reservationV1 } }),
          actor: sourceKey,
          recoveryRegistry: {
            commitWithRecovery: effect => effect,
            start: vi.fn(),
            registerDrain: vi.fn(),
            register(_, operation) {
              recover = operation;
            },
          },
          storage: { sync: async () => {} },
          ownerRepo: Effect.succeed({ readPage }),
          actorChain: Effect.succeed({
            async initializeCheckpoint(input) {
              const reply = await Effect.runPromise(
                makeRpcEnvelope(chain.initializeCheckpoint(input)),
              );
              if (loseCheckpoint) {
                loseCheckpoint = false;
                throw new Error('checkpoint reply lost');
              }
              return reply;
            },
            notifyReady,
            notifyInitializationFailed: () =>
              Promise.reject(new Error('unexpected terminal failure')),
          }),
          versionChain: Effect.succeed({
            async enrollActorFromImportedCheckpoint(enrollment) {
              expect(enrollment.checkpoint).toEqual(checkpoint);
              const reply = await Effect.runPromise(
                makeRpcEnvelope(
                  enrollActorFromImportedCheckpoint({
                    enrollment,
                    resolveActor: () => Effect.succeed(viewerV1),
                    insertSubscriber,
                    commitWithRecovery: effect => effect,
                  }),
                ),
              );
              if (loseEnrollment) {
                loseEnrollment = false;
                throw new Error('enrollment reply lost');
              }
              return reply;
            },
          }),
        });
        return { ...enrollment, recover };
      }
      const first = activate();
      yield* first.start();
      yield* first.recover;
      const rows = () => db.select().from(reservationV1.drizzleSchema).all();
      expect(rows()).toEqual([]);
      expect(yield* Effect.exit(first.requireReady())).toMatchObject({
        cause: { reasons: [{ error: { code: 'actor-initializing' } }] },
      });

      db.run(
        sql`CREATE TRIGGER interrupt BEFORE INSERT ON materializationHead BEGIN SELECT RAISE(ABORT, 'interrupted'); END`,
      );
      expect(yield* Effect.exit(activate().recover)).toMatchObject({
        cause: {
          reasons: [{ error: { code: 'actor-resource-install-failed' } }],
        },
      });
      expect(rows()).toEqual([]);
      expect(chain.readHead(sourceKey)).toBeUndefined();
      db.run(sql`DROP TRIGGER interrupt`);

      expect(
        Exit.findDefect(yield* Effect.exit(activate().recover)),
      ).toMatchObject({ success: { message: 'checkpoint reply lost' } });
      expect(rows()).toMatchObject([{ id: cursor.resourceId }]);
      expect(db.select().from(materializationHead).get()).toMatchObject({
        aggregateIndex: 3,
        dispositionChainHash: checkpoint.dispositionChainHash,
      });
      expect(insertSubscriber).not.toHaveBeenCalled();
      expect(chain.readHead(sourceKey)).toMatchObject({
        initialIndex: 3,
        ownerIndex: 3,
        dispositionChainHash: checkpoint.dispositionChainHash,
      });

      expect(
        Exit.findDefect(yield* Effect.exit(activate().recover)),
      ).toMatchObject({ success: { message: 'enrollment reply lost' } });
      const subscriber = ['viewer', '{"userId":"alice"}', 3];
      expect(insertSubscriber.mock.calls).toEqual([subscriber]);
      expect(notifyReady).not.toHaveBeenCalled();
      const resumed = activate();
      expect(resumed.status()).toEqual({ status: 'initializing' });
      yield* resumed.recover;
      yield* resumed.requireReady();
      expect(notifyReady).toHaveBeenCalledExactlyOnceWith({ sourceKey });
      expect(readPage.mock.calls).toEqual([[null], [cursor], [cursor]]);
      expect(insertSubscriber.mock.calls).toEqual([subscriber, subscriber]);
      expect(db.select().from(exposedCommandOutbox).all()).toEqual([]);
      expect(
        history.select().from(actorChainDbConfig.schema.exposedCommands).all(),
      ).toEqual([]);
      expect(chain.readTip()).toBe(0);
    }),
);

it.effect(
  'records the replay floor without rewinding a prior Actor snapshot',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({ dbConfig });
      const genesis = '0'.repeat(64);
      db.insert(materializationHead)
        .values({
          singletonId: 1,
          aggregateIndex: 3,
          dispositionChainHash: checkpoint.dispositionChainHash,
        })
        .run();
      let recover!: Effect.Effect<void, unknown>;
      const enrollment = makeActorEnrollment({
        db,
        actor: sourceKey,
        indexColumn: materializationHead.aggregateIndex,
        genesis: () => genesis,
        resources: Effect.die('Unexpected resource import'),
        ownerRepo: Effect.die('Unexpected owner snapshot'),
        recoveryRegistry: {
          commitWithRecovery: effect => effect,
          start: vi.fn(),
          registerDrain: vi.fn(),
          register(_, operation) {
            recover = operation;
          },
        },
        storage: { sync: async () => {} },
        actorChain: Effect.succeed({
          initializeCheckpoint: () => success(undefined),
          notifyReady: () => success(undefined),
          notifyInitializationFailed: () =>
            Promise.reject(new Error('unexpected failure')),
        }),
        versionChain: Effect.succeed({
          enrollActorFromImportedCheckpoint: () => success(undefined),
        }),
      });
      yield* enrollment.start();
      yield* recover;
      yield* enrollment.requireReady();
      expect(
        db
          .select()
          .from(aggregateProjectionDbConfig.schema.actorEnrollment)
          .get(),
      ).toMatchObject({
        caughtUpThrough: 0,
        dispositionChainHash: genesis,
      });
      expect(db.select().from(materializationHead).get()).toMatchObject({
        aggregateIndex: 3,
        dispositionChainHash: checkpoint.dispositionChainHash,
      });
    }),
);
