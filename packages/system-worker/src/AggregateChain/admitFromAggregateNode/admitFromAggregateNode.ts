import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { isNextNodePushIndex } from '../../nextNodePushIndex.js';
import { validateReleaseAdmission } from '../../ownerOperations/validateReleaseAdmission.js';
import { requireRegisteredSessionAccess } from '../requireSessionAccess.js';

import { admitFromAggregateNodeTx } from './admitFromAggregateNodeTx.js';
import {
  readAdmittedNodeCommand,
  readAggregateNodeProducer,
} from './aggregateNodePushIndex.js';
import { classifyAggregateAdmissionFailure } from './classifyAggregateAdmissionFailure.js';

/**
 * AggregateChain binds a Node push to producer progress. A successful reply
 * lets the Node advance while finalizeCommandOutbox owns execution.
 *
 * 1. Validate fresh positions and check current Actor access.
 * 2. Commit the page with recovery armed.
 */
export const admitFromAggregateNode = makeFn(
  'AggregateChain.admitFromAggregateNode',
)(function* <E, R>(props: {
  commands: readonly (typeof AggregateNodePushSchema.Type)[];
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  db: IDb;
  key: { systemId: string; aggregateId: string; aggregateName: string };
  admission: (version: number) => Effect.Effect<unknown, E, R>;
}) {
  const { commands, db, key, admission, commitWithRecovery } = props;

  // 1 — An earlier push in this batch can fill the next slot. A concurrent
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
          Effect.tap(spec =>
            requireRegisteredSessionAccess({
              session: { ...key, ...command },
              spec,
            }),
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

  // 2 — A competing push can be compacted even while recovery is arming.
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
