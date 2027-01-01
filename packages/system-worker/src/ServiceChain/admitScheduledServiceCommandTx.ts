import type { ScheduledActorServiceAdmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import { recordScheduledActorAdmission } from '../actorSchedule/scheduledActorAdmissions.js';
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import type { serviceChainDbConfig } from './serviceChainDbConfig.js';

export const admitScheduledServiceCommandTx = makeTx(
  'ServiceChain.admitScheduledServiceCommandTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  command: typeof ScheduledActorServiceAdmissionSchema.Type,
  registered: ISystemSpec,
) {
  yield* checkAdmissionGrant({ command, systemSpec: registered });
  const { id, serviceIndex } = yield* appendServiceCommand(tx, command);
  if (command.schedule.sourceIndex >= serviceIndex) {
    return yield* makeZerospinError('actor-schedule-source-position-invalid');
  }
  recordScheduledActorAdmission(tx, command, {
    ownerVersion: command.serviceVersion,
    ownerIndex: serviceIndex,
    id,
  });
  return { id, serviceIndex };
});
