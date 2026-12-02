import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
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
)(function* (props: {
  commands: readonly unknown[];
  db: IDb;
  key: { systemId: string; aggregateId: string; aggregateName: string };
}) {
  const { commands: submittedCommands, db, key } = props;
  if (submittedCommands.length > 64) {
    return yield* makeZerospinError('aggregate-admission-batch-too-large');
  }
  const commands = yield* validateAggregateSubmission(submittedCommands, key);
  let registered: ISystemSpec | undefined;
  const batchPositions = new Map<string, number>();
  for (const command of commands) {
    const durablePosition = yield* readAggregateNodePushIndex(db, command);
    const lastPushIndex = Math.max(
      batchPositions.get(command.nodeId) ?? 0,
      durablePosition,
    );
    if (yield* isNextNodePushIndex(lastPushIndex, command.pushIndex)) {
      registered = yield* validateReleaseAdmission(command);
      batchPositions.set(command.nodeId, command.pushIndex);
    }
  }
  return yield* admitFromAggregateNodeTx(db, {
    commands,
    key,
    registered,
  }).pipe(Effect.catchCause(cause => classifyAggregateAdmissionFailure(cause)));
});
