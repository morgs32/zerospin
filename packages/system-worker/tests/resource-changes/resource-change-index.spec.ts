import { describe, expect, it } from '@effect/vitest';
import { validateDbSchema } from '@zerospin/core/drizzle/provisionDb/validateDbSchema';
import { openHarnessDb } from '@zerospin/core/testing/systemHarness/openHarnessDb';
import { sql } from 'drizzle-orm';
import { Cause, Effect, Exit } from 'effect';

import { aggregateProjectionDbConfig } from '../../src/aggregateProjection/aggregateProjectionDbConfig.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { serviceProjectionDbConfig } from '../../src/serviceProjection/serviceProjectionDbConfig.ts';
import { serviceVersionRepoDbConfig } from '../../src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';

const liveIndex = sql`SELECT sql FROM sqlite_master WHERE name = 'resource_change_live'`;

describe('Actor selection indexes', () => {
  it.effect(
    'provisions the live-row index only on Actor projections and rejects predicate drift',
    () =>
      Effect.gen(function* () {
        for (const config of [
          aggregateVersionRepoDbConfig,
          serviceVersionRepoDbConfig,
        ]) {
          const db = yield* openHarnessDb(config);
          expect(db.all(liveIndex)).toEqual([]);
        }

        for (const config of [
          aggregateProjectionDbConfig,
          serviceProjectionDbConfig,
        ]) {
          const db = yield* openHarnessDb(config);
          yield* validateDbSchema(db, config);
          expect(db.all(liveIndex)).toEqual([
            {
              sql: 'CREATE INDEX "resource_change_live" ON "resourceChangeIndex" ("lastIndex", "modelName", "resourceId") WHERE "deleted" = 0',
            },
          ]);

          db.run(sql`DROP INDEX resource_change_live`);
          db.run(
            sql`CREATE INDEX resource_change_live ON resourceChangeIndex(lastIndex, modelName, resourceId) WHERE deleted = 1`,
          );
          const exit = yield* Effect.exit(validateDbSchema(db, config));
          expect(
            Exit.isFailure(exit) && Cause.squash(exit.cause),
          ).toMatchObject({
            code: 'db-schema-mismatch',
            message:
              'Database table "resourceChangeIndex" differs from its declaration: index "resource_change_live" predicate differs',
          });
        }
      }),
  );
});
