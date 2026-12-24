import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { eq, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { mapValues } from 'es-toolkit';

import { encodeFailure } from '../contracts/failureCodec.ts';
import { modelOperationConflictCodes } from '../contracts/modelOperationConflictCodes.ts';
import { encodeContractResult } from '../contracts/resultCodec.ts';
import type { IContractOutput, IContractRelease } from '../contracts/types.ts';
import { rowChanges, type IRowChange } from '../drizzle/rowChanges.ts';
import type { ITx } from '../drizzle/types.ts';
import type { IAnyModels } from '../models/types.ts';

import { applyOptimisticOperationsTx } from './applyOptimisticOperationsTx.ts';
import { evaluateSynchronousSavepoint } from './evaluateSynchronousSavepoint.ts';

/** A replay refusal leaves input pending; defects and unexpected failures escape. */
export const replayOptimisticCommandTx = Effect.fn('replayOptimisticCommandTx')(
  function* <R>(props: {
    tx: ITx;
    standaloneModels?: IAnyModels | undefined;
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
    const { tx, standaloneModels, contract, appliedAt, evaluate } = props;
    const replayed = yield* evaluateSynchronousSavepoint({
      tx,
      program: ({ tx }) =>
        Effect.gen(function* () {
          const made = yield* evaluate(tx).pipe(
            Effect.catch(failure =>
              encodeFailure(contract, failure).pipe(
                Effect.flatMap(retained =>
                  Effect.fail(
                    retained.scope !== undefined
                      ? makeZerospinError('pending-command-business-failure')
                      : makeZerospinError(retained),
                  ),
                ),
              ),
            ),
          );
          yield* encodeContractResult(contract, made.result);
          const inverses = yield* applyOptimisticOperationsTx({
            tx,
            operations: made.operations,
            operationsSchema: contract.operationsSchema,
            appliedAt,
          });
          if (
            standaloneModels &&
            hasMissingReplayReference(tx, standaloneModels)
          ) {
            return yield* makeZerospinError(
              'operation-referential-integrity-failed',
            );
          }
          return inverses;
        }).pipe(Effect.scoped),
    }).pipe(Effect.exit);
    if (Exit.isSuccess(replayed)) return replayed.value;
    const reason = replayed.cause.reasons[0];
    if (
      replayed.cause.reasons.length !== 1 ||
      reason === undefined ||
      !Cause.isFailReason(reason)
    ) {
      return yield* Effect.failCause(replayed.cause);
    }
    const failure = reason.error;
    if (
      isZerospinError(failure) &&
      [
        'pending-command-business-failure',
        ...modelOperationConflictCodes,
        'service-resource-deleted',
      ].includes(failure.code)
    ) {
      return null;
    }
    return yield* Effect.fail(failure);
  },
);

/*
 * Standalone has a complete model graph. Its deferred SQLite constraints are checked only at outer commit. Check the final
 * writes inside this command's savepoint so a refused prediction cannot roll
 * back the delivered view. A delete and move in the same command may reorder.
 */
function hasMissingReplayReference(tx: ITx, models: IAnyModels) {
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
