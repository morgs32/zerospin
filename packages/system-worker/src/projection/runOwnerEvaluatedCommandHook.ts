import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import {
  withCommandEvaluationClock,
  withLocalEvaluationContext,
} from '@zerospin/core/contracts/withCommandEvaluationClock';
import type { ITx } from '@zerospin/core/drizzle/types';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  makeCommandScheduleOperations,
  retireCommandSchedule,
} from './applyCommandSchedules.js';

export function runOwnerEvaluatedCommandHook(
  tx: ITx,
  input:
    | {
        aggregateRelease: IAnyAggregateRelease;
        command: IEvaluatedAggregateCommand;
      }
    | { serviceRelease: IAnyServiceRelease; command: IEvaluatedServiceCommand },
) {
  const { command } = input;
  if (command.origin === 'scheduled' && 'schedule' in command) {
    retireCommandSchedule(tx, command.schedule);
  }
  const release =
    'aggregateRelease' in input ? input.aggregateRelease : input.serviceRelease;
  if (!release.onEvaluatedCommand) return Effect.void;

  return withCommandEvaluationClock(
    Effect.suspend(() => {
      const db = makeContractReadDb({
        db: tx,
        ...resolveModels(release),
        fenceRequiredRows: true,
      });
      const operations = makeCommandScheduleOperations({
        tx,
        sourceIndex:
          'aggregateIndex' in command
            ? command.aggregateIndex
            : command.serviceIndex,
        contracts: release.scheduledContracts,
      });
      if ('aggregateRelease' in input) {
        return (
          input.aggregateRelease.onEvaluatedCommand?.({
            command: input.command,
            aggregateId: input.command.aggregateId,
            db,
            ...operations,
          }) ?? Effect.void
        );
      }
      return (
        input.serviceRelease.onEvaluatedCommand?.({
          command: input.command,
          db,
          ...operations,
        }) ?? Effect.void
      );
    }).pipe(
      withLocalEvaluationContext,
      Effect.mapError(error =>
        ensureZerospinError({
          code: 'owner-evaluated-command-hook-failed',
          error,
        }),
      ),
    ),
    command.outcome.finalizedAt,
  );
}
