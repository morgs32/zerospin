import type { ScheduledActorAggregateAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { recordScheduledActorAdmission } from '../actorSchedule/scheduledActorAdmissions.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';

export const admitScheduledAggregateCommandTx = makeTx(
  'AggregateChain.admitScheduledAggregateCommandTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  command: typeof ScheduledActorAggregateAdmissionSchema.Type,
  registered: ISystemSpec,
) {
  yield* prepareAggregateAdmission(tx, command, registered);
  const { id, aggregateIndex } = yield* appendAggregateCommand(tx, command);
  if (command.schedule.sourceIndex >= aggregateIndex) {
    return yield* makeZerospinError('actor-schedule-source-position-invalid');
  }
  recordScheduledActorAdmission(tx, command, {
    ownerVersion: command.aggregateVersion,
    ownerIndex: aggregateIndex,
    id,
  });
  return { id, aggregateIndex };
});
