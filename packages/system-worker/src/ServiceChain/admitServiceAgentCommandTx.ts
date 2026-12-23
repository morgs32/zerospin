import type { AgentServiceSubmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import {
  acknowledgeAgentNodeCommand,
  readActiveProducerPosition,
} from '../agentNodeProducer/agentNodeProducerPosition.js';
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import type { serviceChainDbConfig } from './serviceChainDbConfig.js';

type IServiceKey = { systemId: string; serviceName: string };

export function matchesServiceAgentProducer(
  key: IServiceKey,
  source: IServiceKey & { agentName: string },
  command: typeof AgentServiceSubmissionSchema.Type,
) {
  return (
    source.systemId === key.systemId &&
    source.serviceName === key.serviceName &&
    command.serviceName === key.serviceName &&
    command.agentName === source.agentName
  );
}

/** Fence every admission and duplicate acknowledgement to its active installation. */
export const admitServiceAgentCommandTx = makeTx(
  'ServiceChain.admitFromServiceAgentNode',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    key: IServiceKey;
    source: IServiceKey & { agentName: string };
    pushIndex: number;
    command: typeof AgentServiceSubmissionSchema.Type;
  },
  registered: ISystemSpec | undefined,
) {
  const { key, source, pushIndex, command } = props;
  if (!matchesServiceAgentProducer(key, source, command)) {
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
  if (registered === undefined) {
    return yield* makeZerospinError('command-admission-contract-unavailable');
  }
  yield* checkAdmissionGrant({
    command: { ...command, pushIndex },
    systemSpec: registered,
  });
  yield* appendServiceCommand(tx, { ...command, pushIndex });
  acknowledgeAgentNodeCommand(tx, source.agentName, pushIndex);
  return { agentVersion, acknowledgedPushIndex: pushIndex };
});
