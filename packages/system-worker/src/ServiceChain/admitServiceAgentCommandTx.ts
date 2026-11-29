import type { EncodedAgentServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import {
  acknowledgeAgentNodeCommand,
  readActiveProducerPosition,
} from '../agentNodeProducer/agentNodeProducerPosition.js';
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';
import { readExecutingSystemSpec } from '../workerConfiguration/workerConfiguration.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import type { serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Fence every admission and duplicate acknowledgement to its active installation. */
export const admitServiceAgentCommandTx = makeTx(
  'ServiceChain.admitFromServiceAgentNode',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    key: { systemId: string; serviceName: string };
    source: { systemId: string; serviceName: string; agentName: string };
    pushIndex: number;
    command: typeof EncodedAgentServiceCommandSchema.Type;
  },
  registered?: ISystemSpec,
) {
  const { source, pushIndex, command } = props;
  if (
    source.systemId !== props.key.systemId ||
    source.serviceName !== props.key.serviceName ||
    command.serviceName !== source.serviceName ||
    command.agentName !== source.agentName
  ) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  const { agentVersion } = command;
  const lastPushIndex = yield* readActiveProducerPosition(
    tx,
    source.agentName,
    agentVersion,
  );
  if (pushIndex <= lastPushIndex) {
    return { agentVersion, acknowledgedPushIndex: lastPushIndex };
  }
  if (pushIndex !== lastPushIndex + 1) {
    return yield* makeZerospinError('service-agent-producer-index-mismatch');
  }
  yield* checkAdmissionGrant(command, registered ?? readExecutingSystemSpec());
  yield* appendServiceCommand(tx, command);
  acknowledgeAgentNodeCommand(tx, source.agentName, pushIndex);
  return { agentVersion, acknowledgedPushIndex: pushIndex };
});
