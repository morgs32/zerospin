import type { ScheduledAggregateAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { recordScheduledCommandAdmission } from '../commandSchedule/scheduledCommandAdmissions.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';

export const admitScheduledAggregateCommandTx = makeTx(
  'AggregateChain.admitScheduledAggregateCommandTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  command: typeof ScheduledAggregateAdmissionSchema.Type,
  registered: ISystemSpec,
) {
  yield* prepareAggregateAdmission(tx, command, registered);
  const { hook: _hook, ...scheduledCommand } = command;
  const { id, aggregateIndex } = yield* appendAggregateCommand(
    tx,
    scheduledCommand,
  );
  if (command.schedule.sourceIndex >= aggregateIndex) {
    return yield* makeZerospinError('command-schedule-source-position-invalid');
  }
  recordScheduledCommandAdmission(tx, command.schedule, {
    ownerIndex: aggregateIndex,
    id,
  });
  return { id, aggregateIndex };
});
