import type { IAggregateSocketClientMessage } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { isActorSocketAccessReason } from '@zerospin/core/Node/ActorSocketReadinessSchema';
import { makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch, encodeRpcExit, makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import type { Connection } from 'partyserver';

import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';
import { sessionFailureCode } from '../../sessionFailure.js';
import type { IAggregateConnectionCapabilities } from '../connectionCapabilities.js';
import type { IAggregateSessionConnectionState } from '../connectionState.js';
import { disposeConnection } from '../disposeConnection.js';

import { admitAggregateSessionCommand } from './admitAggregateSessionCommand.js';

/*
 * An Aggregate socket has one in-flight push. Its admission reply can
 * arrive independently of selected history for the same command.
 *
 * 1. Claim the live socket for this push.
 * 2. Ask AggregateChain for admission.
 * 3. Report the result and release the claim.
 */
export const admitAggregateSocketCommand = makeFn(
  'AggregateSessionChain.admitAggregateSocketCommand',
)(function* (props: {
  connection: Connection<IAggregateSessionConnectionState>;
  admission: Extract<IAggregateSessionConnectionState, { phase: 'live' }>;
  capabilities: IAggregateConnectionCapabilities;
  isCurrent: () => boolean;
  command: Extract<
    IAggregateSocketClientMessage,
    { type: 'pushAggregateCommand' }
  >['command'];
  db: IDb;
  key: Extract<IAggregateProjectionKey, { actorName: string }>;
}) {
  const { connection, admission, command, capabilities, db, key, isCurrent } =
    props;
  yield* Effect.uninterruptibleMask(restore =>
    Effect.gen(function* () {
      // 1 — Check and claim in one turn before any competing message can enter.
      const claimed = yield* Effect.sync(() => {
        const current = connection.state;
        if (
          current?.phase !== 'live' ||
          !isCurrent() ||
          current.admissionPushIndex !== null
        ) {
          return false;
        }
        connection.setState({
          ...current,
          admissionPushIndex: command.pushIndex,
        });
        return true;
      });
      if (!isCurrent()) return;
      if (!claimed) {
        disposeConnection({
          db,
          key,
          connection,
          code: 4003,
          reason: 'aggregate-admission-already-pending',
        });
        return;
      }
      yield* Effect.gen(function* () {
        // 2 — Restore interruption only around the call. Cleanup must still run.
        const exit = yield* Effect.exit(
          restore(
            admitAggregateSessionCommand({
              command,
              admission,
              capabilities,
              key,
            }),
          ),
        );

        // 3 — The reply acknowledges admission. Execution may still be pending.
        const settled = yield* encodeRpcExit(exit, emptyTelemetryBatch());
        if (
          !isCurrent() ||
          connection.state?.phase !== 'live' ||
          connection.state.admissionPushIndex !== command.pushIndex
        ) {
          return;
        }
        // Access outages must leave the original staged command retryable.
        if (settled.result._tag === 'Failure') {
          const code = sessionFailureCode(settled.result.failure);
          if (isActorSocketAccessReason(code)) {
            return yield* makeZerospinError(code);
          }
        }
        yield* Effect.sync(() => {
          if (connection.readyState !== 1) return;
          connection.send(
            JSON.stringify(
              settled.result._tag === 'Success'
                ? {
                    type: 'aggregateCommandAdmission',
                    admission: settled.result.success,
                    pushIndex: command.pushIndex,
                  }
                : {
                    type: 'aggregateCommandAdmissionFailed',
                    pushIndex: command.pushIndex,
                    failure: settled.result.failure,
                  },
            ),
          );
        });
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            const current = connection.state;
            if (
              isCurrent() &&
              current?.phase === 'live' &&
              current.admissionPushIndex === command.pushIndex
            ) {
              connection.setState({ ...current, admissionPushIndex: null });
            }
          }),
        ),
      );
    }),
  );
});
