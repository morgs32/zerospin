import type { IAnyError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import type { IActorDelta } from '../aggregateSession/types.ts';
import { makeResourceDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';
import { makeInMemorySQLite3 } from '../drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3.ts';
import { makeSqliteDrizzle } from '../drizzle/make/makeSqliteDrizzle.ts';
import { makeTx, rehearseResult } from '../drizzle/make/makeTx.ts';
import { provisionDbTables } from '../drizzle/provisionDb/provisionDbTables.ts';
import { rowChanges } from '../drizzle/rowChanges.ts';
import type {
  IDatabaseDefinition,
  ISqliteClient,
  ITx,
} from '../drizzle/types.ts';
import { applyInverseOperationTx } from '../models/applyInverseOperationTx.ts';
import type { IInverseOperation } from '../models/InverseOperationSchema.ts';
import { makeSelectedResourceDelta } from '../models/reads/makeSelectedResourceDelta.ts';
import type {
  IAnyModels,
  IEncodedResourceShape,
  IRef,
} from '../models/types.ts';

import { applySelectedResourcesTx } from './applySelectedResourcesTx.ts';
import { makeResourceFromEncodedRow } from './resourceEnvelope.ts';

export type INodeOptimisticView<COMMAND> = {
  rebuild(
    resources: readonly IEncodedResourceShape[],
    commands: readonly COMMAND[],
  ): void;
  snapshot(): readonly IEncodedResourceShape[];
  append(command: COMMAND): IActorDelta;
  reconcile(
    deltas: readonly IActorDelta[],
    resolved: ReadonlySet<number>,
  ): IActorDelta;
  close(): void;
};

type IPreviousRows = Map<
  string,
  { ref: IRef; previous: IEncodedResourceShape | undefined }
>;

type IPrediction<COMMAND> = {
  command: COMMAND;
  inverses: readonly IInverseOperation[] | null;
};

// Deleting a parent checks the referring rows both in SQLite and during replay.
// Supply missing lookup indexes only on this private, in-memory connection.
const provisionNodeProjection = makeTx('provisionNodeProjection')(function* (
  tx: ITx,
  definition: IDatabaseDefinition,
) {
  yield* provisionDbTables(tx, { definition });
  if (!definition.references.length) return;
  const names = new Set(
    definition.provisioning.flatMap(table => [
      table.name.toLowerCase(),
      ...table.indexes.map(index => index.name.toLowerCase()),
    ]),
  );
  let ordinal = 0;
  for (const { source, sourceColumn, descriptor } of definition.references) {
    if (
      descriptor.unique ||
      source.indexes.some(
        index => index.columns[0] === sourceColumn && !index.where,
      )
    ) {
      continue;
    }
    let name;
    do {
      name = `node_reference_${++ordinal}`;
    } while (names.has(name));
    tx.run(
      sql`CREATE INDEX ${sql.identifier(name)} ON ${sql.identifier(source.physicalName)} (${sql.identifier(sourceColumn)})`,
    );
  }
});

/** The projection lives in one synchronous SQLite connection for the lifetime of its Node. */
export async function makeNodeOptimisticView<
  COMMAND extends { pushIndex: number },
>(props: {
  models: IAnyModels;
  openMemory?: (() => Promise<ISqliteClient>) | undefined;
  runSync<A, E>(program: Effect.Effect<A, E, unknown>): A;
  replay(
    tx: ITx,
    command: COMMAND,
  ): Effect.Effect<readonly IInverseOperation[] | null, unknown, unknown>;
}): Promise<
  INodeOptimisticView<COMMAND> & {
    rehearseCommitted<A, E, R>(
      program: (tx: ITx) => Effect.Effect<A, E, R>,
    ): Effect.Effect<A, E | IAnyError, R>;
  }
> {
  const { models, runSync, replay, openMemory } = props;
  const client = await (openMemory ?? makeInMemorySQLite3)();
  try {
    const config = makeResourceDbConfig({ models });
    const db = makeSqliteDrizzle(client, config);
    runSync(provisionNodeProjection(db, config.definition));
    let predictions: IPrediction<COMMAND>[] = [];
    const replayAll = Effect.fn('replayNodeOriginals')(function* (props: {
      tx: ITx;
      commands: readonly COMMAND[];
    }) {
      const { tx, commands } = props;
      const replayed: IPrediction<COMMAND>[] = [];
      for (const command of commands) {
        replayed.push({ command, inverses: yield* replay(tx, command) });
      }
      return replayed;
    });
    const rebuild = makeTx('rebuildNodeOptimisticView')(function* (
      tx: ITx,
      resources: readonly IEncodedResourceShape[],
      commands: readonly COMMAND[],
    ) {
      yield* applySelectedResourcesTx({
        tx,
        models,
        delta: { upserted: resources, deleted: [] },
        replace: true,
      });
      return yield* replayAll({ tx, commands });
    });
    const append = makeTx('appendNodePrediction')(function* (
      tx: ITx,
      command: COMMAND,
    ) {
      tx.run(sql`PRAGMA defer_foreign_keys = ON`);
      const inverses = yield* replay(tx, command);
      const delta = yield* netChanges({ tx, models });
      return { prediction: { command, inverses }, delta };
    });
    const undoPredictions = Effect.fn('undoNodePredictions')(function* (props: {
      tx: ITx;
      capture?: (ref: IRef) => void;
    }) {
      const { tx, capture } = props;
      tx.run(sql`PRAGMA defer_foreign_keys = ON`);
      for (const { inverses } of predictions.toReversed()) {
        if (!inverses) continue;
        for (const operation of inverses.toReversed()) {
          capture?.({
            modelName: operation.modelName,
            id: operation.resourceId,
          });
          yield* applyInverseOperationTx({
            tx,
            model: models[operation.modelName]!,
            operation,
          });
        }
      }
    });
    // Capture visible rows before undo. Replay can also touch rows that none of the old predictions reached.
    const reconcile = makeTx('reconcileNodePredictions')(function* (
      tx: ITx,
      deltas: readonly IActorDelta[],
      resolved: ReadonlySet<number>,
    ) {
      const prior: IPreviousRows = new Map();
      const capture = (ref: IRef) => {
        const key = rowKey(ref);
        if (!prior.has(key)) {
          prior.set(key, { ref, previous: readRow(tx, models, ref) });
        }
      };
      for (const delta of deltas) {
        for (const ref of delta.deleted) capture(ref);
        for (const row of delta.upserted) capture(row);
      }
      yield* undoPredictions({ tx, capture });
      for (const delta of deltas) {
        yield* applySelectedResourcesTx({ tx, models, delta });
      }
      const remaining = predictions
        .filter(({ command }) => !resolved.has(command.pushIndex))
        .map(({ command }) => command);
      const replayed = yield* replayAll({ tx, commands: remaining });
      const delta = yield* netChanges({ tx, models, prior });
      return { replayed, delta };
    });
    let closed = false;
    return {
      // Standalone execution reads committed rows. Rollback restores the predictions
      // without rerunning contracts or exposing the temporary undo to subscribers.
      rehearseCommitted(program) {
        return rehearseResult(db, tx =>
          Effect.gen(function* () {
            yield* undoPredictions({ tx });
            return yield* program(tx);
          }),
        );
      },
      rebuild(resources, commands) {
        predictions = runSync(rebuild(db, resources, commands));
      },
      snapshot() {
        const resources: IEncodedResourceShape[] = [];
        mapValues(models, model => {
          for (const row of db.select().from(model.drizzleSchema).all()) {
            resources.push(makeResourceFromEncodedRow(row, model));
          }
        });
        return resources;
      },
      append(command) {
        const { prediction, delta } = runSync(append(db, command));
        predictions.push(prediction);
        return delta;
      },
      reconcile(deltas, resolved) {
        const { replayed, delta } = runSync(reconcile(db, deltas, resolved));
        // Only replace the undo log after SQLite has committed, including deferred reference checks.
        predictions = replayed;
        return delta;
      },
      close: () => {
        if (!closed) {
          closed = true;
          client.sqlite3.close(client.db);
        }
      },
    };
  } catch (error) {
    client.sqlite3.close(client.db);
    throw error;
  }
}

function readRow(tx: ITx, models: IAnyModels, ref: IRef) {
  const { modelName, id } = ref;
  const model = models[modelName]!;
  const table = model.drizzleSchema;
  const row = tx.select().from(table).where(eq(table.id, id)).get();
  return row && makeResourceFromEncodedRow(row, model);
}

const rowKey = (ref: IRef) => JSON.stringify([ref.modelName, ref.id]);

const netChanges = Effect.fn('nodePredictionChanges')(function* (props: {
  tx: ITx;
  models: IAnyModels;
  prior?: IPreviousRows;
}) {
  const { tx, models } = props;
  const prior: IPreviousRows = props.prior ?? new Map();
  // Savepoints merge only successful operation writes. The first write supplies
  // the preimage for rows touched exclusively by newly evaluated predictions.
  for (const [modelName, changes] of rowChanges(tx)!) {
    const model = models[modelName]!;
    for (const change of changes) {
      const id = (change.before ?? change.after)!.id;
      if (typeof id !== 'string') throw new Error('Missing Node resource ID');
      const key = rowKey({ modelName, id });
      if (prior.has(key)) continue;
      const row = change.before
        ? yield* model.table.encodeRow(change.before)
        : undefined;
      prior.set(key, {
        ref: { modelName, id },
        previous: row && makeResourceFromEncodedRow(row, model),
      });
    }
  }
  const before: IEncodedResourceShape[] = [];
  const after: IEncodedResourceShape[] = [];
  for (const { ref, previous } of prior.values()) {
    if (previous) before.push(previous);
    const row = readRow(tx, models, ref);
    if (row) after.push(row);
  }
  return makeSelectedResourceDelta({ before, after });
});
