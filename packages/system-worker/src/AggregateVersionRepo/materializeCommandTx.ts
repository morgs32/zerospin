import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IResourceDbConfig, ITx } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import { capturePublications } from '@zerospin/core/models/reads/capturePublications';
import type { IAnyModels } from '@zerospin/core/models/types';
import { System } from '@zerospin/core/system/System';
import { encodeError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import type { aggregateVersionRepoDbConfig } from './aggregateVersionRepoDbConfig.js';
import { retainPublications } from './selectionPublications.js';
import { executeAggregateCommandTx } from './utils/executeAggregateCommandTx.js';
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
        }
      | {
          mode: 'replay';
          rebuildThrough?: number | undefined;
          originalActorClaims?: never;
          retainedCommand: IEvaluatedAggregateCommand | null;
          preparedReplayPayload?: IPreparedAggregateReplayPayload | undefined;
        }
    ),
    denied: boolean,
  ) {
    const {
      row,
      aggregateRelease,
      key,
      mode,
      retainedCommand,
      preparedReplayPayload,
    } = props;

    // 1 — Reconstruction applies only saved model operations at the recorded
    // time. Re-evaluating could produce a different result or repeat work.
    const commandContext = yield* readAggregateCommandTx(tx, row, key, mode);
    if (commandContext === undefined) return;
    if (mode === 'replay' && retainedCommand !== null) {
      return yield* restoreEvaluatedCommandTx(tx, {
        commandContext,
        aggregateRelease,
        retainedCommand,
      });
    }

    // 2 — An access refusal still occupies this position. Bypass the program
    // and retain a failure with no operations.
    // A rebuilding release publishes the completed snapshot at enrollment,
    // without exposing each intermediate state of its predecessor.
    const rebuildThrough = mode === 'replay' ? props.rebuildThrough : undefined;
    const publish =
      rebuildThrough === undefined || row.aggregateIndex === rebuildThrough
        ? yield* capturePublications({
            system: yield* System,
            systemId: key.systemId,
            db: tx,
            release: aggregateRelease,
            aggregateId: key.aggregateId,
            snapshot: rebuildThrough !== undefined,
          })
        : undefined;
    const execution = denied
      ? {
          kind: 'failure' as const,
          failure: yield* encodeError(makeZerospinError('actor-access-denied')),
        }
      : yield* executeAggregateCommandTx(
          tx,
          commandContext,
          aggregateRelease,
          mode,
          preparedReplayPayload,
          props.originalActorClaims,
        );

    // 3 — An advanced cursor without the complete evaluated command would
    // leave no way to publish after a restart.
    const command = yield* makeEvaluatedAggregateCommand(
      commandContext,
      execution,
    );
    if (publish) {
      yield* retainPublications(tx, row.aggregateIndex, yield* publish);
    }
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
  const denied = row.actorAccess?._tag === 'ActorAccessDenied';
  const program = commitWithRecovery(materialize(db, materialization, denied));
  if (
    denied ||
    row.payload === null ||
    (mode === 'replay' && materialization.retainedCommand !== null)
  ) {
    return program;
  }
  return provideReleaseLayer(aggregateRelease, program);
}
