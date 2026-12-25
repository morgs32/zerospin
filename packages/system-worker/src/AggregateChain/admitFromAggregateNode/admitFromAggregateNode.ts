import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { getEmittingSystemSpec } from '../../ownerOperations/getEmittingSystemSpec.js';
import { validateReleaseAdmission } from '../../ownerOperations/validateReleaseAdmission.js';
import { requireRegisteredSessionAccess } from '../sessionAccess.js';

import { admitFromAggregateNodeTx } from './admitFromAggregateNodeTx.js';
import {
  readAdmittedNodeCommand,
  readAggregateNodeProducer,
} from './aggregateNodePushIndex.js';
import { classifyAggregateAdmissionFailure } from './classifyAggregateAdmissionFailure.js';
import { validateAggregateSubmission } from './validateAggregateSubmission.js';

/**
 * AggregateChain binds a Node push to producer progress. A successful reply
 * lets the Node advance while finalizeCommandOutbox owns execution.
 *
 * 1. Validate the submitted page.
 * 2. Validate fresh positions and check current Actor access.
 * 3. Commit the page with recovery armed.
 */
export const admitFromAggregateNode = makeFn(
  'AggregateChain.admitFromAggregateNode',
)(function* <E, R>(props: {
  commands: readonly unknown[];
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  db: IDb;
  key: { systemId: string; aggregateId: string; aggregateName: string };
  admission: (version: number) => Effect.Effect<unknown, E, R>;
}) {
  const {
    commands: submittedCommands,
    db,
    key,
    admission,
    commitWithRecovery,
  } = props;

  // 1 — Reject an oversized page before reading or advancing any producer.
  if (submittedCommands.length > 64) {
    return yield* makeZerospinError('aggregate-admission-batch-too-large');
  }
  const commands = yield* validateAggregateSubmission(submittedCommands, key);

  // 2 — An earlier push in this batch can fill the next slot. A concurrent
  // retry can also commit while release validation is in flight.
  const batchPositions = new Map<string, number>();
  const entries = [];
  for (const command of commands) {
    const durablePosition = yield* readAggregateNodeProducer({ db, command });
    const lastPushIndex = Math.max(
      batchPositions.get(command.nodeId) ?? 0,
      durablePosition?.lastPushIndex ?? 0,
    );
    const fresh = yield* isNextNodePushIndex(lastPushIndex, command.pushIndex);
    const registered = fresh
      ? yield* admission(command.aggregateVersion).pipe(
          Effect.andThen(() =>
            validateReleaseAdmission({ ...command, origin: 'session' }),
          ),
          Effect.catch(error =>
            readAggregateNodeProducer({ db, command }).pipe(
              Effect.flatMap(position =>
                (position?.lastPushIndex ?? 0) >= command.pushIndex
                  ? Effect.succeed(undefined)
                  : Effect.fail(error),
              ),
            ),
          ),
        )
      : undefined;
    const spec =
      registered ??
      (yield* getEmittingSystemSpec({
        aggregateName: key.aggregateName,
        aggregateVersion: command.aggregateVersion,
      }));
    yield* requireRegisteredSessionAccess({
      session: { ...key, ...command },
      spec,
    });
    if (fresh) batchPositions.set(command.nodeId, command.pushIndex);
    const admittedCommand =
      durablePosition && durablePosition.lastPushIndex >= command.pushIndex
        ? yield* readAdmittedNodeCommand({
            db,
            key,
            command,
            producer: durablePosition,
          })
        : undefined;
    entries.push({ command, registered, admittedCommand });
  }

  // 3 — A competing push can be compacted even while recovery is arming.
  // Roll back the whole page before reading published history. Each retry
  // supplies one more immutable input and rechecks every producer under makeTx.
  for (;;) {
    const result = yield* admitFromAggregateNodeTx(db, { entries, key }).pipe(
      commitWithRecovery,
      Effect.catchTag('ReadPublishedNodePush', request =>
        Effect.succeed(request),
      ),
      Effect.catchCause(cause => classifyAggregateAdmissionFailure(cause)),
    );
    if (Array.isArray(result)) return result;
    const { entry, producer } = result;
    entry.admittedCommand = yield* readAdmittedNodeCommand({
      db,
      key,
      command: entry.command,
      producer,
    });
  }
});
