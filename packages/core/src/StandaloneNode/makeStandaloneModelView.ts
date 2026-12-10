import { makeZerospinError, type IZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import type { IAggregateNodeCommand } from '../AggregateNode/types.ts';
import type {
  IActorDelta,
  IAggregateSessionDefinition,
} from '../aggregateSession/types.ts';
import { makeResourceDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';
import { makeInMemorySQLite3 } from '../drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3.ts';
import { makeSqliteDrizzle } from '../drizzle/make/makeSqliteDrizzle.ts';
import { makeTx, rehearseResult } from '../drizzle/make/makeTx.ts';
import { provisionDb } from '../drizzle/provisionDb/provisionDb.ts';
import type { ISqliteClient, ITx } from '../drizzle/types.ts';
import type { IEncodedResourceShape } from '../models/types.ts';
import { applySelectedResourcesTx } from '../Node/applySelectedResourcesTx.ts';
import {
  makeEncodedRowFromResource,
  makeResourceFromEncodedRow,
} from '../Node/resourceEnvelope.ts';
import { isSoleAsyncSuspension } from '../sessionExecution/isSoleAsyncSuspension.ts';
import { replayAggregateCommandTx } from '../sessionExecution/replayAggregateCommandTx.ts';

export interface IStandaloneModelView {
  close(): void;
  predict(
    commands: readonly IAggregateNodeCommand[],
  ): readonly IEncodedResourceShape[];
  replaceBaseline(resources: readonly IEncodedResourceShape[]): void;
  applyCommitted(delta: IActorDelta): void;
  evaluate<A, E, R>(
    program: (tx: ITx) => Effect.Effect<A, E, R>,
  ): Effect.Effect<
    A,
    | E
    | IZerospinError<
        'drizzle-transaction-failed' | 'program-must-be-synchronous'
      >,
    R
  >;
}

/** Committed StandaloneNode models stay resident. Evaluation and optimistic replay borrow them under rollback. */
export async function makeStandaloneModelView(props: {
  sessionDefinition: IAggregateSessionDefinition;
  openMemory?: (() => Promise<ISqliteClient>) | undefined;
  runSync<A, E>(program: Effect.Effect<A, E, unknown>): A;
}): Promise<IStandaloneModelView> {
  const { sessionDefinition, runSync, openMemory } = props;
  const { models } = sessionDefinition;
  const client = await (openMemory ?? makeInMemorySQLite3)();
  try {
    const config = makeResourceDbConfig({ models });
    const db = makeSqliteDrizzle(client, config);
    runSync(provisionDb({ db, definition: config.definition }));
    const readResources = (source: Pick<ITx, 'select'>) => {
      const resources: IEncodedResourceShape[] = [];
      for (const model of Object.values(models)) {
        for (const row of source.select().from(model.drizzleSchema).all()) {
          resources.push(makeResourceFromEncodedRow(row, model));
        }
      }
      return resources;
    };
    const replaceBaseline = makeTx('replaceStandaloneModels')(function* (
      tx: ITx,
      resources: readonly IEncodedResourceShape[],
    ) {
      yield* applySelectedResourcesTx({
        tx,
        models,
        delta: { upserted: resources, deleted: [] },
        replace: true,
      });
    });
    const applyCommitted = makeTx('applyCommittedStandaloneDelta')(function* (
      tx: ITx,
      delta: IActorDelta,
    ) {
      tx.run(sql`PRAGMA defer_foreign_keys = ON`);
      for (const ref of delta.deleted) {
        const model = models[ref.modelName];
        if (model === undefined) {
          return yield* makeZerospinError('node-resource-model-invalid');
        }
        tx.delete(model.drizzleSchema)
          .where(eq(model.drizzleSchema.id, ref.id))
          .run();
      }
      for (const resource of delta.upserted) {
        const model = models[resource.modelName];
        if (model === undefined) {
          return yield* makeZerospinError('node-resource-model-invalid');
        }
        const values = makeEncodedRowFromResource(resource, model);
        tx.insert(model.drizzleSchema)
          .values(values)
          .onConflictDoUpdate({ target: model.drizzleSchema.id, set: values })
          .run();
      }
    });
    const evaluate = Effect.fn('evaluateStandaloneModels')(function* <A, E, R>(
      program: (tx: ITx) => Effect.Effect<A, E, R>,
    ) {
      const exit = yield* Effect.exit(rehearseResult(db, program));
      if (Exit.isSuccess(exit)) return exit.value;
      if (isSoleAsyncSuspension(exit.cause)) {
        return yield* makeZerospinError({
          code: 'program-must-be-synchronous',
          message:
            'Programs and their capabilities must complete synchronously',
        });
      }
      return yield* Effect.failCause(exit.cause);
    });
    let closed = false;
    return {
      evaluate,
      replaceBaseline(resources) {
        runSync(replaceBaseline(db, resources));
      },
      applyCommitted(delta) {
        runSync(applyCommitted(db, delta));
      },
      predict(commands) {
        if (commands.length === 0) return readResources(db);
        return runSync(
          rehearseResult(db, tx =>
            Effect.gen(function* () {
              tx.run(sql`PRAGMA defer_foreign_keys = ON`);
              for (const command of commands) {
                yield* replayAggregateCommandTx({
                  tx,
                  definition: sessionDefinition,
                  command,
                  aggregateId: command.aggregateId,
                  claims: command.claims,
                  stagedAt: new Date(command.stagingOutcome.completedAt),
                });
              }
              // Rehearsal always rolls back. Check the complete graph as a real COMMIT would.
              if (tx.values(sql`PRAGMA foreign_key_check`).length > 0) {
                return yield* makeZerospinError(
                  'operation-referential-integrity-failed',
                );
              }
              return readResources(tx);
            }),
          ),
        );
      },
      close() {
        if (closed) return;
        closed = true;
        client.sqlite3.close(client.db);
      },
    };
  } catch (error) {
    client.sqlite3.close(client.db);
    throw error;
  }
}
