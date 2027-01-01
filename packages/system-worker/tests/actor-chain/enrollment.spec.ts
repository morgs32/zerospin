import { expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { vi } from 'vitest';

import { aggregateProjectionDbConfig } from '../../src/aggregateProjection/aggregateProjectionDbConfig.js';
import { makeActorEnrollment } from '../../src/projection/makeActorEnrollment.js';
import { reservationV1 } from '../declarations/models/reservationV1.js';

const dbConfig = makeResourceDbConfig({
  models: { reservation: reservationV1 },
  otherTables: aggregateProjectionDbConfig.tables,
});
const { materializationHead } = aggregateProjectionDbConfig.schema;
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
  'resumes isolated installation and recovers after losing the final storage acknowledgement',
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
      let loseFinalReply = false;
      function activate() {
        let recover!: Effect.Effect<void, unknown>;
        const enrollment = makeActorEnrollment({
          db,
          indexColumn: materializationHead.aggregateIndex,
          genesis: () => undefined,
          resources: Effect.succeed({ models: { reservation: reservationV1 } }),
          recoveryRegistry: {
            commitWithRecovery: effect => effect,
            start: vi.fn(),
            registerDrain: vi.fn(),
            register(_, operation) {
              recover = operation;
            },
          },
          storage: {
            sync: async () => {
              if (loseFinalReply) {
                loseFinalReply = false;
                throw new Error('storage acknowledgement lost');
              }
            },
          },
          ownerRepo: Effect.succeed({ readPage }),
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

      loseFinalReply = true;
      expect(
        Exit.findDefect(yield* Effect.exit(activate().recover)),
      ).toMatchObject({ success: { message: 'storage acknowledgement lost' } });
      expect(rows()).toMatchObject([{ id: cursor.resourceId }]);
      expect(db.select().from(materializationHead).get()).toMatchObject({
        aggregateIndex: 3,
        dispositionChainHash: checkpoint.dispositionChainHash,
      });
      const resumed = activate();
      expect(resumed.status()).toEqual({ status: 'initializing' });
      yield* resumed.recover;
      yield* resumed.requireReady();
      yield* activate().recover;
      expect(readPage.mock.calls).toEqual([[null], [cursor], [cursor]]);
    }),
);
