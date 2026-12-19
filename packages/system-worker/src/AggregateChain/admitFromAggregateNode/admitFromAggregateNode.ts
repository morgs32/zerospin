import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { validateReleaseAdmission } from '../../ownerOperations/validateReleaseAdmission.js';
import { getSessionGrant } from '../getSessionGrant/getSessionGrant.js';

import { admitFromAggregateNodeTx } from './admitFromAggregateNodeTx.js';
import { readAggregateNodeProducer } from './aggregateNodePushIndex.js';
import { classifyAggregateAdmissionFailure } from './classifyAggregateAdmissionFailure.js';
import { validateAggregateSubmission } from './validateAggregateSubmission.js';

/**
 * AggregateChain binds a Node push to producer progress. A successful reply
 * lets the Node advance while finalizeCommandOutbox owns execution.
 *
 * 1. Validate the submitted page.
 * 2. Check the session grant and prepare fresh positions.
 * 3. Commit the page with recovery armed.
 */
export const admitFromAggregateNode = makeFn(
  'AggregateChain.admitFromAggregateNode',
)(function* <E, R>(props: {
  commands: readonly unknown[];
  grantId?: string | undefined;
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
    grantId,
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
    const durablePosition = yield* readAggregateNodeProducer(db, command);
    if ((durablePosition?.grantId ?? undefined) !== grantId) {
      return yield* makeZerospinError('session-access-revoked');
    }
    if (grantId !== undefined) {
      const { actorName, aggregateVersion, claims } = command;
      if (typeof claims.userId !== 'string' || !claims.userId) {
        return yield* makeZerospinError('session-access-revoked');
      }
      yield* getSessionGrant({
        db,
        key,
        request: {
          actorName,
          aggregateVersion,
          userId: claims.userId,
          grantId,
        },
      });
    }
    const lastPushIndex = Math.max(
      batchPositions.get(command.nodeId) ?? 0,
      durablePosition?.lastPushIndex ?? 0,
    );
    if (!(yield* isNextNodePushIndex(lastPushIndex, command.pushIndex))) {
      entries.push({ command, registered: undefined });
      continue;
    }
    const registered = yield* admission(command.aggregateVersion).pipe(
      Effect.andThen(() => validateReleaseAdmission(command)),
      Effect.catch(error =>
        readAggregateNodeProducer(db, command).pipe(
          Effect.flatMap(position =>
            (position?.lastPushIndex ?? 0) >= command.pushIndex
              ? Effect.succeed(undefined)
              : Effect.fail(error),
          ),
        ),
      ),
    );
    batchPositions.set(command.nodeId, command.pushIndex);
    entries.push({ command, registered });
  }

  // 3 — The transaction rechecks producer progress so two callers cannot
  // append the same push or acknowledge a gap.
  return yield* admitFromAggregateNodeTx(db, {
    entries,
    key,
    grantId,
  }).pipe(
    commitWithRecovery,
    Effect.catchCause(cause => classifyAggregateAdmissionFailure(cause)),
  );
});
