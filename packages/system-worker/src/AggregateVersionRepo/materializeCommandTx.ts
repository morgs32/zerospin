import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IResourceDbConfig, ITx } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyModels } from '@zerospin/core/models/types';
import { encodeError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import type { aggregateVersionRepoDbConfig } from './aggregateVersionRepoDbConfig.js';
import { executeAggregateCommandTx } from './utils/executeAggregateCommandTx.js';
import { makeEvaluatedAggregateCommand } from './utils/makeEvaluatedAggregateCommand.js';
import { readAggregateCommandTx } from './utils/readAggregateCommandTx.js';
import type { IPreparedAggregateReplayPayload } from './utils/resolveAggregateExecution.js';
import { restoreEvaluatedCommandTx } from './utils/restoreEvaluatedCommandTx.js';
import { retainEvaluatedCommandTx } from './utils/retainEvaluatedCommandTx.js';

export function wasSessionAccessRevoked(command: IAdmittedAggregateCommand) {
  const result = command.outcome?.result;
  return (
    command.kind === 'actor' &&
    result?._tag === 'Failure' &&
    result.failure.scope === undefined &&
    result.failure.code === 'session-access-revoked'
  );
}

/** Execute one ordered admitted command and commit its output, outcome and progress atomically. */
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
          accessGranted?: boolean;
          retainedCommand?: never;
          preparedReplayPayload?: never;
        }
      | {
          mode: 'replay';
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
    const commandContext = yield* readAggregateCommandTx(tx, row, key, mode);
    if (commandContext === undefined) return;
    if (mode === 'replay' && retainedCommand !== null) {
      return yield* restoreEvaluatedCommandTx(tx, {
        commandContext,
        aggregateRelease,
        retainedCommand,
      });
    }
    const execution = denied
      ? {
          kind: 'failure' as const,
          failure: yield* encodeError(
            makeZerospinError('session-access-revoked'),
          ),
        }
      : yield* executeAggregateCommandTx(
          tx,
          commandContext,
          aggregateRelease,
          mode,
          preparedReplayPayload,
        );
    const command = yield* makeEvaluatedAggregateCommand(
      commandContext,
      execution,
    );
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
  if (
    mode === 'original' &&
    row.kind === 'actor' &&
    aggregateRelease.actors[row.actorName]?.sessionAccess !== undefined &&
    materialization.accessGranted === undefined
  ) {
    return Effect.fail(makeZerospinError('session-access-unavailable'));
  }
  const denied =
    mode === 'original'
      ? materialization.accessGranted === false
      : wasSessionAccessRevoked(row);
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
