import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import {
  ensureZerospinError,
  makeZerospinError,
  mapParseError,
} from '@zerospin/error';
import type { IAdmittedAggregateCommand } from '@zerospin/system-worker/AggregateChain/types';
import type { IAggregateReplayAdapterRequest } from '@zerospin/system-worker/aggregateReplayAdapter/AggregateReplayAdapterRequestSchema';
import { prepareAggregateReplayInputForRelease } from '@zerospin/system-worker/aggregateReplayAdapter/prepareAggregateReplayInputForRelease';
import { findRetainedAggregateReplaySource } from '@zerospin/system-worker/aggregateReplayAdapter/prepareAggregateReplaySource';
import { materializeCommandTx } from '@zerospin/system-worker/AggregateVersionRepo/materializeCommandTx';
import { readAggregateMaterializationHead } from '@zerospin/system-worker/AggregateVersionRepo/readAggregateMaterializationHead';
import { findExecutionContract } from '@zerospin/system-worker/AggregateVersionRepo/utils/findExecutionContract';
import {
  PreparedAggregateReplayPayloadSchema,
  type IPreparedAggregateReplayPayload,
} from '@zerospin/system-worker/AggregateVersionRepo/utils/resolveAggregateExecution';
import type { IRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import type { makeSelectionFanoutQueue } from '@zerospin/system-worker/makeSelectionFanoutQueue/makeSelectionFanoutQueue';
import type * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as Semaphore from 'effect/Semaphore';
import { isEqual } from 'es-toolkit';

import { findEvaluatedCommand } from '../readEvaluatedCommand/findEvaluatedCommand.js';
import { readEvaluatedCommand } from '../readEvaluatedCommand/readEvaluatedCommand.js';
import { validateCommandIdentity } from '../validateCommandIdentity.js';

type IPrepareReplayPayload = (
  request: IAggregateReplayAdapterRequest,
  signal: AbortSignal,
) => Promise<IPreparedAggregateReplayPayload>;

/**
 * AggregateVersionRepo consumes finalized input for one release. A retained result
 * must reproduce this release’s state even if the authored program has changed.
 *
 * 1. Check finalization and local progress.
 * 2. Look for this release’s previous output.
 * 3. Prepare fresh input outside the execution permit.
 * 4. Restore or evaluate, then verify the committed identity.
 */
export const replayCommand = Effect.fn('AggregateVersionRepo.replayCommand')(
  function* (props: {
    db: IDb;
    key: {
      systemId: string;
      aggregateId: string;
      aggregateName: string;
      aggregateVersion: number;
    };
    command: IAdmittedAggregateCommand;
    execution: Semaphore.Semaphore;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
    captureActorDiscoveries?: Parameters<
      typeof materializeCommandTx
    >[1]['captureActorDiscoveries'];
    source: 'pull' | 'push' | 'predecessor';
    selectionFanout?: Pick<
      ReturnType<typeof makeSelectionFanoutQueue>,
      'drainBacklog'
    >;
    prepareReplayPayload?: IPrepareReplayPayload | undefined;
  }) {
    const {
      db,
      key,
      command: delivered,
      execution,
      commitWithRecovery,
      source,
      selectionFanout,
      prepareReplayPayload,
    } = props;

    // 1 — A redelivery below the head must agree with a saved command. The
    // head alone cannot prove that the input at this position matches.
    if (delivered.origin !== 'subscription' && delivered.outcome === null) {
      return yield* makeZerospinError('aggregate-replay-command-pending');
    }
    // A predecessor page carries its own outcome. Only the Chain supplies
    // the original outcome and private access decision for first evaluation.
    const command =
      source === 'pull'
        ? delivered
        : yield* validateCommandIdentity(undefined, delivered, key);
    if (source === 'push' && !isEqual(delivered, command)) {
      return yield* makeZerospinError('aggregate-command-identity-mismatch');
    }
    if (
      command.aggregateIndex <=
      readAggregateMaterializationHead(db).aggregateIndex
    ) {
      yield* readEvaluatedCommand({
        db,
        key,
        aggregateIndex: command.aggregateIndex,
        command,
      });
      return;
    }

    // 2 — The original release already committed before the Chain finalized
    // the input. A missing original is a history gap.
    const retainedCommand = yield* findEvaluatedCommand({
      db,
      key,
      aggregateIndex: command.aggregateIndex,
      command,
    });
    if (
      retainedCommand === null &&
      command.origin !== 'subscription' &&
      command.aggregateVersion === key.aggregateVersion
    ) {
      return yield* makeZerospinError('aggregate-committed-result-missing');
    }
    const system = yield* System;
    const registry = yield* getByKeyOrThrow({
      record: system.aggregates,
      key: key.aggregateName,
      recordKind: 'aggregates',
    });
    const aggregateRelease = yield* getByKeyOrThrow({
      record: registry.releases,
      key: key.aggregateVersion,
      recordKind: 'listed versions',
    });

    // 3 — Resolve missing source information or a down adapter before SQL.
    // A pinned source still validates a denial before any authored evaluation
    // can be skipped.
    let preparedReplayPayload: IPreparedAggregateReplayPayload | undefined;
    let preparedReceivingFacts: Effect.Success<
      ReturnType<typeof prepareAggregateReplayInputForRelease>
    >['receivingFacts'];
    if (command.origin !== 'subscription') {
      const sourceRelease = registry.releases[command.aggregateVersion];
      const retainedSource =
        retainedCommand === null &&
        (sourceRelease === undefined || command.origin === 'continuation')
          ? findRetainedAggregateReplaySource(aggregateRelease, command)
          : undefined;
      if (
        prepareReplayPayload !== undefined &&
        retainedCommand === null &&
        // The child's original operation and codec are available in this build.
        (command.origin !== 'continuation' || retainedSource === undefined)
      ) {
        const receivingContract = findExecutionContract(
          aggregateRelease,
          command,
        );
        const needsDownAdapter =
          command.actorAccess?._tag !== 'ActorAccessDenied' &&
          receivingContract !== undefined &&
          receivingContract.version < command.contractVersion;
        const needsSourceProvenance =
          (sourceRelease === undefined && retainedSource === undefined) ||
          ('actorName' in command &&
            sourceRelease?.actors[command.actorName]?.version !==
              command.actorVersion);
        if (needsDownAdapter || needsSourceProvenance) {
          const request = {
            systemId: key.systemId,
            aggregateId: key.aggregateId,
            aggregateName: key.aggregateName,
            aggregateIndex: command.aggregateIndex,
            commandId: command.id,
            receivingAggregateVersion: key.aggregateVersion,
          };
          const prepare = (input: IAggregateReplayAdapterRequest) =>
            Effect.tryPromise({
              try: signal => prepareReplayPayload(input, signal),
              catch: error =>
                ensureZerospinError({
                  code: 'aggregate-replay-adapter-failed',
                  error,
                }),
            }).pipe(
              Effect.timeoutOrElse({
                duration: '1 second',
                orElse: () =>
                  Effect.fail(
                    makeZerospinError('aggregate-replay-adapter-timeout'),
                  ),
              }),
              Effect.flatMap(reply =>
                Schema.decodeUnknownEffect(
                  PreparedAggregateReplayPayloadSchema,
                )(reply, { onExcessProperty: 'error' }).pipe(
                  mapParseError({
                    code: 'aggregate-replay-adapter-output-invalid',
                    prefix: 'Invalid Aggregate replay adapter output',
                  }),
                ),
              ),
            );
          const result = yield* prepareAggregateReplayInputForRelease({
            command,
            release: aggregateRelease,
            prepare: receivingIdentity =>
              prepare(
                receivingIdentity === undefined
                  ? request
                  : { ...request, receivingIdentity },
              ),
          });
          preparedReplayPayload = result.prepared;
          preparedReceivingFacts = result.receivingFacts;
        }
      }
    }
    const context: Context.Context<unknown> = yield* Effect.context<unknown>();

    // 4 — materializeCommandTx rechecks the head under the permit. If a
    // concurrent delivery won, compare its retained output after release.
    const materialize = execution.withPermits(1)(
      materializeCommandTx(db, {
        row: command,
        captureActorDiscoveries: props.captureActorDiscoveries,
        commitWithRecovery,
        aggregateRelease,
        key,
        mode: 'replay',
        retainedCommand,
        preparedReplayPayload,
        preparedReceivingFacts,
      }).pipe(Effect.provideContext(context)),
    );
    // Startup must finish this pull before the alarm can deliver a full
    // backlog. Release the execution permit for delivery and retry the same
    // prepared command once. A continuing outage still returns backpressure.
    const committed = yield* materialize.pipe(
      Effect.catch(error => {
        if (
          error === AdapterRefused ||
          error.code !== 'selection-backlog-full' ||
          source !== 'pull' ||
          !selectionFanout
        ) {
          return Effect.fail(error);
        }
        return selectionFanout.drainBacklog().pipe(Effect.andThen(materialize));
      }),
    );
    if (committed === undefined) {
      yield* readEvaluatedCommand({
        db,
        key,
        aggregateIndex: command.aggregateIndex,
        command,
      });
    } else {
      yield* validateCommandIdentity(command, committed, key);
    }
  },
  Effect.scoped,
);
