import * as Effect from 'effect/Effect';

import type { IDb } from '../drizzle/types.ts';
import type { ISelection } from '../models/make/makeQueryDbVersion.ts';

import { operationRowNotFound } from './getResourceRow.ts';
import type { IContractOutput } from './types.ts';

/** Test membership inside the captured selection so ordering and limits still apply. */
export const checkActorWrites = Effect.fn('checkActorWrites')(
  function* (props: {
    db: Pick<IDb, '_'>;
    selection:
      | {
          actor: { capturedSelections: Readonly<Record<string, ISelection>> };
          identity: Readonly<Record<string, unknown>>;
        }
      | undefined;
    operations: readonly IContractOutput[];
    phase: 'before' | 'after';
  }) {
    const { db, selection, operations, phase } = props;
    if (!selection) return;
    const seen = new Set<string>();
    // A first create has no prior row to authorize. A last delete has no
    // surviving row. Ignore intermediate visibility, including temporary moves.
    const ordered = phase === 'before' ? operations : operations.toReversed();
    for (const operation of ordered) {
      if (
        operation.operationName === 'command' ||
        operation.operationName === 'external'
      ) {
        continue;
      }
      const { model, resourceId, operationName } = operation;
      const key = JSON.stringify([model.modelName, resourceId]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (
        phase === 'before'
          ? operationName === 'create'
          : operationName === 'delete'
      ) {
        continue;
      }
      const query = selection.actor.capturedSelections[model.modelName]?.bind(
        selection.identity,
      );
      if (
        !query ||
        db._.session
          .prepareQuery(
            {
              sql: `select 1 from (${query.sql}) where id = ? limit 1`,
              params: [...query.params, resourceId],
            },
            'arrays',
            false,
            'get',
          )
          .get() === undefined
      ) {
        return yield* operationRowNotFound({
          modelName: model.modelName,
          resourceId,
          operationName,
        });
      }
    }
  },
);
