import { makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { mapValues } from 'es-toolkit';

import type { IAggregateSessionDefinition } from '../aggregateSession/types.ts';
import { encodeCommandRefusal } from '../contracts/failureCodec.ts';
import { encodeContractResult } from '../contracts/resultCodec.ts';
import type { IContractOutput, IContractRelease } from '../contracts/types.ts';
import { rowChanges, type IRowChange } from '../drizzle/rowChanges.ts';
import type { ITx } from '../drizzle/types.ts';
import { isSubscribed } from '../models/selectionModels.ts';

import { applyOptimisticOperationsTx } from './applyOptimisticOperationsTx.ts';
import { evaluateSynchronousSavepoint } from './evaluateSynchronousSavepoint.ts';

/** A replay refusal leaves input pending; defects and unexpected failures escape. */
export const replayOptimisticCommandTx = Effect.fn('replayOptimisticCommandTx')(
  function* <R>(props: {
    tx: ITx;
    standaloneSession?: IAggregateSessionDefinition | undefined;
    contract: IContractRelease;
    appliedAt: Date;
    evaluate(tx: ITx): Effect.Effect<
      {
        result: unknown;
        operations: readonly IContractOutput[];
      },
      unknown,
      R
    >;
  }) {
    const { tx, standaloneSession, contract, appliedAt, evaluate } = props;
    const replayed = yield* evaluateSynchronousSavepoint({
      tx,
      program: ({ tx }) =>
        Effect.gen(function* () {
          const made = yield* evaluate(tx);
          yield* encodeContractResult(contract, made.result);
          const inverses = yield* applyOptimisticOperationsTx({
            tx,
            operations: made.operations,
            operationsSchema: contract.operationsSchema,
            appliedAt,
          });
          if (
            standaloneSession &&
            hasMissingReplayReference(tx, standaloneSession)
          ) {
            return yield* makeZerospinError(
              'operation-referential-integrity-failed',
            );
          }
          return inverses;
        }).pipe(Effect.scoped),
    }).pipe(Effect.exit);
    if (Exit.isSuccess(replayed)) return replayed.value;

    // Only a single declared refusal or model conflict can hide a prediction.
    // An accompanying defect must abort installation with the complete cause.
    yield* encodeCommandRefusal({ contract, cause: replayed.cause });
    return null;
  },
);

/*
 * SQLite defers standalone foreign keys until outer commit. Check the command's
 * final writes inside its savepoint so a refusal preserves the delivered view.
 */
function hasMissingReplayReference(
  tx: ITx,
  session: IAggregateSessionDefinition,
) {
  const { models } = session;
  const changes = rowChanges(tx);
  if (!changes) return false;
  for (const [name, writes] of changes) {
    const model = models[name]!;
    const latest = new Map<string, IRowChange['after']>();
    for (const write of writes) {
      const id = (write.after ?? write.before)?.id;
      if (typeof id !== 'string') {
        throw makeZerospinError('node-resource-invalid');
      }
      latest.set(id, write.after);
    }
    for (const [id, row] of latest) {
      if (row) {
        const missing = mapValues(model.table.shape, (field, column) => {
          const value = row[String(column)];
          if (!field.references || value === null) return false;
          if (typeof value !== 'string') {
            throw makeZerospinError('node-resource-invalid');
          }
          const parent = models[field.references.tableName]!.drizzleSchema;
          return !tx
            .select({ id: parent.id })
            .from(parent)
            .where(eq(parent.id, value))
            .get();
        });
        if (Object.values(missing).some(Boolean)) return true;
      } else {
        for (const child of Object.values(models)) {
          // A publisher can use the same table name and ID for an unrelated row.
          if (isSubscribed(session, child.modelName)) continue;
          const table = child.drizzleSchema;
          const referenced = mapValues(child.table.shape, (field, column) => {
            if (field.references?.tableName !== name) return false;
            const key = sql.identifier(String(column));
            return tx
              .select({ id: table.id })
              .from(table)
              .where(sql`${key} = ${id}`)
              .limit(1)
              .get();
          });
          if (Object.values(referenced).some(Boolean)) return true;
        }
      }
    }
  }
  return false;
}
