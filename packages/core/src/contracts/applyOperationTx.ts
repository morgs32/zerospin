/*
 * Operation application snapshots `inverseOperation` and `previousUpdatedAt`
 * before writing with the caller-provided `appliedAt`. Both transaction phases
 * share validation and inverse-state capture. Deferred callers leave
 * reference refusal to their enclosing COMMIT.
 *
 * Projection replay remakes inverse state against local resources. Callers
 * that need rollback retain the returned `IAppliedOperation`.
 */
import {
  makeZerospinError,
  mapParseError,
  prettyUnknownFailure,
} from '@zerospin/error';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { DrizzleQueryError, eq } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues, omitBy } from 'es-toolkit';

import { rowChanges } from '../drizzle/rowChanges.ts';
import { sqliteEffect } from '../drizzle/sqliteEffect.ts';
import type { IDbConfig, ITx } from '../drizzle/types.ts';
import { encodeModelFields } from '../models/encodeModelFields.ts';

import { getResourceRow } from './getResourceRow.ts';
import { boundOperationCodecs } from './operationCodecs.ts';
import type { IAnyOperation, IAppliedOperation } from './types.ts';

interface IOperationApplicationProps<CONFIG extends IDbConfig> {
  tx: ITx<CONFIG> | SqliteRemoteDatabase;
  operation: IAnyOperation & {
    readonly encodedAttributes?: Readonly<Record<string, unknown>>;
  };
  appliedAt: Date;
  physicalTableName?: string | undefined;
}

export const applyOperationTx = Effect.fn('applyOperationTx')(function* <
  CONFIG extends IDbConfig,
>(props: IOperationApplicationProps<CONFIG>) {
  const { operation, physicalTableName } = props;
  const { model, operationName, resourceId } = operation;
  const write = <A>(work: () => A | PromiseLike<A>) =>
    sqliteEffect(work).pipe(
      Effect.catchCause(cause => {
        const [reason] = cause.reasons;
        if (
          cause.reasons.length !== 1 ||
          !reason ||
          !Cause.isDieReason(reason)
        ) {
          return Effect.failCause(cause);
        }
        // Drizzle's wrapper includes bound values. Only inspect the SQLite
        // diagnostic so a submitted value cannot turn a storage fault into a refusal.
        const error = reason.defect;
        const sqlite = error instanceof DrizzleQueryError ? error.cause : error;
        if (!(sqlite instanceof Error)) return Effect.failCause(cause);
        const { message } = sqlite;
        const table = physicalTableName ?? model.modelName;
        const unique = message.startsWith(
          `UNIQUE constraint failed: ${table}.`,
        );
        if (!unique && !/^foreign key constraint failed/i.test(message)) {
          return Effect.failCause(cause);
        }
        return Effect.fail(
          makeZerospinError({
            code: unique
              ? 'operation-unique-conflict'
              : 'operation-referential-integrity-failed',
            message: `Cannot apply ${operationName} operation to "${model.modelName}.${resourceId}" because it violates ${unique ? 'a unique constraint' : 'a persisted reference'}`,
            cause: prettyUnknownFailure(sqlite),
            extra: { modelName: model.modelName, resourceId, operationName },
          }),
        );
      }),
    );
  return yield* applyOperationWithWrite(props, write);
});

/** Apply inside a transaction that already enabled SQLite's deferred reference checks. */
export const applyDeferredOperationTx = Effect.fn('applyDeferredOperationTx')(
  function* <CONFIG extends IDbConfig>(
    props: IOperationApplicationProps<CONFIG>,
  ) {
    // Deferred reference refusal belongs to the enclosing transaction's COMMIT.
    return yield* applyOperationWithWrite<CONFIG, never>(props, sqliteEffect);
  },
);

function applyOperationWithWrite<CONFIG extends IDbConfig, WRITE_ERROR>(
  props: IOperationApplicationProps<CONFIG>,
  write: <A>(work: () => A | PromiseLike<A>) => Effect.Effect<A, WRITE_ERROR>,
) {
  const {
    appliedAt,
    operation: submittedOperation,
    tx,
    physicalTableName,
  } = props;
  return Effect.gen(function* () {
    const operation =
      submittedOperation.operationName === 'update'
        ? {
            ...submittedOperation,
            body: {
              ...submittedOperation.body,
              attributes: omitBy(
                submittedOperation.body.attributes,
                value => value === undefined,
              ),
            },
          }
        : submittedOperation;
    const table =
      physicalTableName === undefined
        ? operation.model.drizzleSchema
        : makeDrizzleSchemaFromTable(operation.model.table, undefined, false, {
            name: physicalTableName,
            indexes: [],
          });
    const { model, operationName, resourceId } = operation;
    const codecs = boundOperationCodecs(operation);
    const changes = rowChanges(tx);
    const tableName = physicalTableName ?? model.modelName;
    if (operation.modelVersion !== model.version) {
      return yield* makeZerospinError({
        code: 'operation-model-version-invalid',
        message: 'Operation must bind its exact model version',
      });
    }
    let encodedBefore: Readonly<Record<string, unknown>> | null = null;
    let encodedAttributes: Readonly<Record<string, unknown>> | null = null;
    let inverseOperation: IAppliedOperation['inverseOperation'] = null;
    let previousUpdatedAt: Date | null = null;

    switch (operationName) {
      case 'delete': {
        const { resourceRow, encodedRow } = yield* getResourceRow({
          tx,
          model,
          operationName,
          resourceId,
          table,
        });
        const resource = yield* Schema.decodeUnknownEffect(
          Schema.toType(model.resourceJsonCodec),
        )(resourceRow).pipe(
          mapParseError({
            code: 'delete-resource-row-invalid',
            prefix: `Failed to validate deleted resource "${resourceId}"`,
          }),
        );
        inverseOperation = { resource };
        encodedBefore = encodedRow;
        previousUpdatedAt = resourceRow.updatedAt;

        yield* write(() =>
          tx.delete(table).where(eq(table.id, resourceId)).run(),
        );
        changes?.append(tableName, { before: resourceRow, encodedBefore });
        break;
      }
      case 'create': {
        yield* Schema.decodeUnknownEffect(Schema.toType(codecs.create))(
          operation.body,
          { onExcessProperty: 'error' },
        ).pipe(
          mapParseError({
            code: 'invalid-operation-body',
            prefix: 'Invalid create attributes',
          }),
        );
        encodedAttributes =
          operation.encodedAttributes ??
          (yield* encodeModelFields({
            model,
            fields: operation.body.attributes,
          }));
        const time = operation.body.sourceTime ?? {
          createdAt: appliedAt,
          updatedAt: appliedAt,
        };
        yield* write(() =>
          tx
            .insert(table)
            .values({
              id: resourceId,
              ...time,
              ...encodedAttributes,
            })
            .run(),
        );
        changes?.append(tableName, {
          after: {
            id: resourceId,
            ...time,
            ...operation.body.attributes,
          },
        });
        break;
      }
      case 'update': {
        yield* Schema.decodeUnknownEffect(Schema.toType(codecs.update))(
          operation.body,
          { onExcessProperty: 'error' },
        ).pipe(
          mapParseError({
            code: 'invalid-operation-body',
            prefix: 'Invalid update operation',
          }),
        );
        const { resourceRow, encodedRow } = yield* getResourceRow({
          tx,
          model,
          operationName,
          resourceId,
          table,
        });
        const { attributes } = operation.body;
        const rawAttributes = mapValues(
          attributes,
          (_value, key) => resourceRow[String(key)],
        );
        const rowAttributes = yield* Schema.decodeUnknownEffect(
          Schema.toType(codecs.rowPatch),
        )(rawAttributes, { onExcessProperty: 'error' }).pipe(
          mapParseError({
            code: 'failed-to-decode-row-attributes',
            prefix: `Failed to capture changed attributes for "${model.modelName}"`,
          }),
        );
        inverseOperation = { attributes: rowAttributes };
        encodedBefore = encodedRow;
        previousUpdatedAt = resourceRow.updatedAt;
        encodedAttributes =
          operation.encodedAttributes ??
          (yield* encodeModelFields({
            model,
            fields: operation.body.attributes,
          }));
        const time = operation.body.sourceTime ?? { updatedAt: appliedAt };
        yield* write(() =>
          tx
            .update(table)
            .set({
              ...time,
              ...encodedAttributes,
            })
            .where(eq(table.id, resourceId))
            .run(),
        );
        changes?.append(tableName, {
          before: resourceRow,
          encodedBefore,
          after: { ...resourceRow, ...attributes, ...time },
        });
        break;
      }
      case 'move': {
        const body = yield* Schema.decodeUnknownEffect(codecs.moveType)(
          operation.body,
          { onExcessProperty: 'error' },
        ).pipe(
          mapParseError({
            code: 'invalid-operation-body',
            prefix: 'Invalid move operation',
          }),
        );
        const { resourceRow, encodedRow } = yield* getResourceRow({
          tx,
          model,
          operationName,
          resourceId,
          table,
        });
        const prior = yield* Schema.decodeUnknownEffect(codecs.moveInverseType)(
          { property: body.property, prevId: resourceRow[body.property] },
        ).pipe(
          mapParseError({
            code: 'move-prior-state-invalid',
            prefix: 'Invalid persisted move property',
          }),
        );
        if (!Object.is(prior.prevId, body.prevId)) {
          return yield* makeZerospinError({
            code: 'operation-move-precondition-failed',
            message: `Move prior value does not match persisted "${model.modelName}.${body.property}"`,
          });
        }
        inverseOperation = prior;
        encodedBefore = encodedRow;
        previousUpdatedAt = resourceRow.updatedAt;

        yield* write(() =>
          tx
            .update(table)
            .set({
              [body.property]: body.nextId,
              updatedAt: appliedAt,
            })
            .where(eq(table.id, resourceId))
            .run(),
        );
        changes?.append(tableName, {
          before: resourceRow,
          encodedBefore,
          after: {
            ...resourceRow,
            [body.property]: body.nextId,
            updatedAt: appliedAt,
          },
        });
        break;
      }
      default: {
        const _exhaustive: never = operationName;
        throw new Error(
          `applyOperationTx operation invariant failed: ${String(_exhaustive)}`,
        );
      }
    }

    return {
      ...operation,
      appliedAt,
      previousUpdatedAt,
      encodedAttributes,
      encodedBefore,
      inverseOperation,
    };
  });
}
