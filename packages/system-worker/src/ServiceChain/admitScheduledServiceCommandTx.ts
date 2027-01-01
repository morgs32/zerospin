import type { ScheduledServiceAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { recordScheduledCommandAdmission } from '../commandSchedule/scheduledCommandAdmissions.js';
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import type { serviceChainDbConfig } from './serviceChainDbConfig.js';

export const admitScheduledServiceCommandTx = makeTx(
  'ServiceChain.admitScheduledServiceCommandTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  command: typeof ScheduledServiceAdmissionSchema.Type,
  registered: ISystemSpec,
) {
  yield* checkAdmissionGrant({ command, systemSpec: registered });
  const { hook: _hook, ...scheduledCommand } = command;
  const { id, serviceIndex } = yield* appendServiceCommand(
    tx,
    scheduledCommand,
  );
  if (command.schedule.sourceIndex >= serviceIndex) {
    return yield* makeZerospinError('command-schedule-source-position-invalid');
  }
  recordScheduledCommandAdmission(tx, command.schedule, {
    ownerIndex: serviceIndex,
    id,
  });
  return { id, serviceIndex };
});
