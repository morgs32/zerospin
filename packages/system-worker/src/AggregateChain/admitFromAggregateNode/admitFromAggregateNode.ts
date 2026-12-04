import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { validateReleaseAdmission } from '../../ownerOperations/validateReleaseAdmission.js';

import { admitFromAggregateNodeTx } from './admitFromAggregateNodeTx.js';
import { readAggregateNodePushIndex } from './aggregateNodePushIndex.js';
import { classifyAggregateAdmissionFailure } from './classifyAggregateAdmissionFailure.js';
import { validateAggregateSubmission } from './validateAggregateSubmission.js';

/** Decode once, then decide each command in one synchronous retention transaction. */
export const admitFromAggregateNode = makeFn(
  'AggregateChain.admitFromAggregateNode',
)(function* <E, R>(props: {
  commands: readonly unknown[];
  db: IDb;
  key: { systemId: string; aggregateId: string; aggregateName: string };
  admission: (
    version: number,
    commandId: string,
  ) => Effect.Effect<unknown, E, R>;
}) {
  const { commands: submittedCommands, db, key, admission } = props;
  if (submittedCommands.length > 64) {
    return yield* makeZerospinError('aggregate-admission-batch-too-large');
  }
  const commands = yield* validateAggregateSubmission(submittedCommands, key);
  const batchPositions = new Map<string, number>();
  const entries = [];
  for (const command of commands) {
    const durablePosition = yield* readAggregateNodePushIndex(db, command);
    const lastPushIndex = Math.max(
      batchPositions.get(command.nodeId) ?? 0,
      durablePosition,
    );
    if (!(yield* isNextNodePushIndex(lastPushIndex, command.pushIndex))) {
      entries.push({ command, registered: undefined });
      continue;
    }
    const registered = yield* admission(
      command.aggregateVersion,
      command.id,
    ).pipe(
      Effect.andThen(() => validateReleaseAdmission(command)),
      Effect.catch(error =>
        readAggregateNodePushIndex(db, command).pipe(
          Effect.flatMap(position =>
            position >= command.pushIndex
              ? Effect.succeed(undefined)
              : Effect.fail(error),
          ),
        ),
      ),
    );
    batchPositions.set(command.nodeId, command.pushIndex);
    entries.push({ command, registered });
  }
  return yield* admitFromAggregateNodeTx(db, { entries, key }).pipe(
    Effect.catchCause(cause => classifyAggregateAdmissionFailure(cause)),
  );
});
