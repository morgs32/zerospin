import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IEvaluatedAggregateCommand } from '../contracts/evaluatedAggregateCommand.ts';
import type { IEvaluatedServiceCommand } from '../contracts/evaluatedServiceCommand.ts';
import { makeContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import {
  withCommandEvaluationClock,
  withLocalEvaluationContext,
} from '../contracts/withCommandEvaluationClock.ts';
import type { ITx } from '../drizzle/types.ts';
import { resolveModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import {
  makeCommandScheduleOperations,
  retireCommandSchedule,
} from './applyCommandSchedules.ts';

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
