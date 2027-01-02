import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { runOwnerEvaluatedCommandHook } from '@zerospin/core/commandSchedule/runOwnerEvaluatedCommandHook';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, IResourceDbConfig, ITx } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyModels } from '@zerospin/core/models/types';
import { System } from '@zerospin/core/system/System';
import {
  encodeError,
  makeZerospinError,
  type IAnyError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import { prepareAggregateReplayInputForRelease } from '../aggregateReplayAdapter/prepareAggregateReplayInputForRelease.js';
import {
  findRetainedAggregateReplaySource,
  prepareAggregateReplayInput,
  validateAggregateReplayDecision,
} from '../aggregateReplayAdapter/prepareAggregateReplaySource.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { captureSelectionChanges } from '../makeSelectionFanoutQueue/captureSelectionChanges.js';
import { aggregateSelectionBacklogLimit } from '../makeSelectionFanoutQueue/selectionStorage.js';

import type { aggregateVersionRepoDbConfig } from './aggregateVersionRepoDbConfig.js';
import { executeAggregateCommandTx } from './utils/executeAggregateCommandTx.js';
import { findExecutionContract } from './utils/findExecutionContract.js';
import { makeEvaluatedAggregateCommand } from './utils/makeEvaluatedAggregateCommand.js';
import { readAggregateCommandTx } from './utils/readAggregateCommandTx.js';
import type { IPreparedAggregateReplayPayload } from './utils/resolveAggregateExecution.js';
import { restoreEvaluatedCommandTx } from './utils/restoreEvaluatedCommandTx.js';
import { retainEvaluatedCommandTx } from './utils/retainEvaluatedCommandTx.js';

/**
 * AggregateVersionRepo commits resource writes, the materialization head and
 * the complete pending AggregateVersionChain publication in one transaction.
 *
 * 1. Verify the next position and recover retained output.
 * 2. Determine the release-local result.
 * 3. Retain publication with progress.
 */
const materialize = makeTx('AggregateVersionRepo.materializeCommandTx')(
  function* (
    tx: ITx<
      IResourceDbConfig<IAnyModels, typeof aggregateVersionRepoDbConfig.tables>
    >,
    props: {
      row: IAdmittedAggregateCommand;
      aggregateRelease: IAnyAggregateRelease;
      captureActorDiscoveries?:
        | ((
            tx: Pick<IDb, '_'>,
            through: number,
            operations: readonly { operationName: string }[],
          ) => Effect.Effect<void, IAnyError>)
        | undefined;

      selectionBacklogLimit?: number;
      key: {
        systemId: string;
        aggregateId: string;
        aggregateName: string;
        aggregateVersion: number;
      };
    } & (
      | {
          mode: 'original';
          originalActorClaims?: Readonly<Record<string, unknown>> | undefined;
          retainedCommand?: never;
          preparedReplayPayload?: never;
          preparedReceivingFacts?: never;
        }
      | {
          mode: 'replay';
          originalActorClaims?: never;
          retainedCommand: IEvaluatedAggregateCommand | null;
          preparedReplayPayload?: IPreparedAggregateReplayPayload | undefined;
          preparedReceivingFacts?:
            | Parameters<typeof executeAggregateCommandTx>[6]
            | undefined;
        }
    ),
    denied: boolean,
  ) {
    const {
      row,
      aggregateRelease,
      selectionBacklogLimit = aggregateSelectionBacklogLimit,
      key,
      mode,
      retainedCommand,
      preparedReplayPayload: pinnedInput,
    } = props;

    // 1 — Reconstruction applies only saved model operations at the recorded
    // time. Re-evaluating could produce a different result or repeat work.
    const commandContext = yield* readAggregateCommandTx(tx, row, key, mode);
    if (commandContext === undefined) return;
    if (mode === 'replay' && retainedCommand !== null) {
      const restored = yield* restoreEvaluatedCommandTx(tx, {
        commandContext,
        aggregateRelease,
        retainedCommand,
      });
      if (props.captureActorDiscoveries) {
        yield* props.captureActorDiscoveries(
          tx,
          restored.aggregateIndex,
          restored.operations,
        );
      }
      yield* runOwnerEvaluatedCommandHook(tx, {
        aggregateRelease,
        command: restored,
      });
      return restored;
    }

    // 2 — Validate original evidence before an access denial can bypass evaluation.
    const { command: admitted } = commandContext;
    const originalOutcome =
      mode === 'replay' && admitted.origin !== 'subscription'
        ? yield* validateAggregateReplayDecision(admitted)
        : undefined;
    let preparedReplayPayload = pinnedInput;
    let preparedReceivingFacts = props.preparedReceivingFacts;
    if (
      admitted.origin !== 'subscription' &&
      originalOutcome !== undefined &&
      preparedReplayPayload === undefined
    ) {
      const system = yield* System;
      const listedSource =
        system.aggregates[admitted.aggregateName]?.releases[
          admitted.aggregateVersion
        ];
      const sourceRelease =
        listedSource ??
        findRetainedAggregateReplaySource(aggregateRelease, admitted);
      if (sourceRelease === undefined) {
        return yield* makeZerospinError('actor-contract-lineage-unsupported');
      }
      const receivingActor =
        'actorName' in admitted
          ? aggregateRelease.actors[admitted.actorName]
          : undefined;
      const receivingContract = findExecutionContract(
        aggregateRelease,
        admitted,
      );
      const prepared = yield* prepareAggregateReplayInputForRelease({
        command: admitted,
        release: aggregateRelease,
        prepare: receivingIdentity =>
          withCommandEvaluationClock(
            prepareAggregateReplayInput({
              release: sourceRelease,
              request: {
                command: admitted,
                receivingActorVersion: receivingActor?.version ?? null,
                receivingContractVersion: receivingContract?.version ?? null,
                ...(receivingIdentity === undefined
                  ? {}
                  : { receivingIdentity }),
              },
              actor:
                'actorName' in admitted
                  ? listedSource?.actors[admitted.actorName]
                  : undefined,
            }),
            originalOutcome.finalizedAt,
          ),
      });
      preparedReplayPayload = prepared.prepared;
      preparedReceivingFacts = prepared.receivingFacts;
    }
    if (
      mode === 'replay' &&
      denied !== (preparedReplayPayload?._tag === 'Denied')
    ) {
      return yield* makeZerospinError(
        'aggregate-replay-prepared-payload-invalid',
      );
    }
    const retainChanges = yield* captureSelectionChanges({
      tx,
      release: aggregateRelease,
      sourceIndex: row.aggregateIndex,
      backlogLimit: selectionBacklogLimit,
    });
    const execution = denied
      ? {
          kind: 'failure' as const,
          failure:
            originalOutcome?._tag === 'Failure'
              ? originalOutcome.failure
              : yield* encodeError(makeZerospinError('actor-access-denied')),
        }
      : yield* executeAggregateCommandTx(
          tx,
          commandContext,
          aggregateRelease,
          mode,
          preparedReplayPayload,
          props.originalActorClaims,
          preparedReceivingFacts,
        );

    // 3 — An advanced cursor without the complete evaluated command would
    // leave no way to publish after a restart.
    const command = yield* makeEvaluatedAggregateCommand(
      commandContext,
      execution,
    );
    // A full selection backlog must roll back the whole transaction so
    // AggregateChain can retry this admitted command at the same position.
    yield* retainChanges;
    if (props.captureActorDiscoveries) {
      yield* props.captureActorDiscoveries(
        tx,
        command.aggregateIndex,
        command.operations,
      );
    }
    yield* runOwnerEvaluatedCommandHook(tx, { aggregateRelease, command });
    return yield* retainEvaluatedCommandTx(tx, command);
  },
);

export function materializeCommandTx(
  db: Parameters<typeof materialize>[0],
  props: Parameters<typeof materialize>[1] & {
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { commitWithRecovery, ...materialization } = props;
  const { row, mode, aggregateRelease } = materialization;
  if (mode === 'original' && 'claims' in row && !row.actorAccess) {
    return Effect.fail(makeZerospinError('session-access-unavailable'));
  }
  const denied =
    row.origin !== 'subscription' &&
    row.actorAccess?._tag === 'ActorAccessDenied';
  const program = commitWithRecovery(materialize(db, materialization, denied));
  // Private updates use only the retained projection and release-local tables.
  if (
    row.origin === 'subscription' ||
    denied ||
    row.payload === null ||
    (mode === 'replay' && materialization.retainedCommand !== null)
  ) {
    return program;
  }
  return provideReleaseLayer(aggregateRelease, program);
}
