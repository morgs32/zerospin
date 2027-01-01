import { expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { emptyTelemetryBatch, makeRpcEnvelope } from '@zerospin/logger';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { vi } from 'vitest';

import { aggregateProjectionDbConfig } from '../../src/aggregateProjection/aggregateProjectionDbConfig.js';
import { makeActorEnrollment } from '../../src/projection/makeActorEnrollment.js';
import { enrollActorFromImportedCheckpoint } from '../../src/resourceBranch/enrollActorFromImportedCheckpoint/enrollActorFromImportedCheckpoint.js';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.js';
import { reservationV1 } from '../declarations/models/reservationV1.js';

const dbConfig = makeResourceDbConfig({
  models: { reservation: reservationV1 },
  otherTables: aggregateProjectionDbConfig.tables,
});
const { materializationHead } = aggregateProjectionDbConfig.schema;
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
  'resumes installation and retries lost enrollment and readiness replies at the final checkpoint',
  () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({ dbConfig });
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
      let loseEnrollment = true;
      let loseReady = true;
      const initializeCheckpoint = vi.fn(() => success(undefined));
      const notifyReady = vi.fn(async () => {
        if (loseReady) {
          loseReady = false;
          throw new Error('ready reply lost');
        }
        return success(undefined);
      });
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
          serviceDelivery: {
            actorChain: Effect.succeed({
              initializeCheckpoint,
              notifyReady,
              notifyInitializationFailed: () => success(undefined),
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
          },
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
      db.run(sql`DROP TRIGGER interrupt`);

      expect(
        Exit.findDefect(yield* Effect.exit(activate().recover)),
      ).toMatchObject({ success: { message: 'enrollment reply lost' } });
      expect(rows()).toMatchObject([{ id: cursor.resourceId }]);
      expect(db.select().from(materializationHead).get()).toMatchObject({
        aggregateIndex: 3,
        dispositionChainHash: checkpoint.dispositionChainHash,
      });
      const subscriber = ['viewer', '{"userId":"alice"}', 3];
      expect(insertSubscriber.mock.calls).toEqual([subscriber]);
      const resumed = activate();
      expect(resumed.status()).toEqual({ status: 'initializing' });
      expect(
        Exit.findDefect(yield* Effect.exit(resumed.recover)),
      ).toMatchObject({
        success: { message: 'ready reply lost' },
      });
      yield* resumed.requireReady();
      yield* activate().recover;
      expect(initializeCheckpoint.mock.calls).toEqual([
        [{ sourceKey, checkpoint }],
        [{ sourceKey, checkpoint }],
      ]);
      expect(notifyReady.mock.calls).toEqual([
        [{ sourceKey }],
        [{ sourceKey }],
      ]);
      expect(readPage.mock.calls).toEqual([[null], [cursor], [cursor]]);
      expect(insertSubscriber.mock.calls).toEqual([subscriber, subscriber]);
    }),
);
