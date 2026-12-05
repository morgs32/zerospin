import type { AgentAggregateSubmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';

import {
  acknowledgeAgentNodeCommand,
  readActiveProducerPosition,
} from '../agentNodeProducer/agentNodeProducerPosition.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';

type IAggregateKey = {
  systemId: string;
  aggregateName: string;
  aggregateId: string;
};

export function matchesAggregateAgentProducer(
  key: IAggregateKey,
  source: IAggregateKey & { agentName: string },
  command: typeof AgentAggregateSubmissionSchema.Type,
) {
  return (
    source.systemId === key.systemId &&
    source.aggregateName === key.aggregateName &&
    source.aggregateId === key.aggregateId &&
    command.aggregateName === key.aggregateName &&
    command.aggregateId === key.aggregateId &&
    command.agentName === source.agentName
  );
}

/** Fence every admission and duplicate acknowledgement to its active installation. */
export const admitAggregateAgentCommandTx = makeTx(
  'AggregateChain.admitAggregateAgentCommandTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    key: IAggregateKey;
    source: IAggregateKey & { agentName: string };
    pushIndex: number;
    command: typeof AgentAggregateSubmissionSchema.Type;
  },
  registered: ISystemSpec | undefined,
) {
  const { key, source, pushIndex, command } = props;
  if (!matchesAggregateAgentProducer(key, source, command)) {
    return yield* makeZerospinError('aggregate-producer-binding-invalid');
  }
  const { agentName, agentVersion } = command;
  const lastPushIndex = yield* readActiveProducerPosition(
    tx,
    agentName,
    agentVersion,
  );
  if (pushIndex <= lastPushIndex) {
    return { agentVersion, acknowledgedPushIndex: lastPushIndex };
  }
  if (pushIndex !== lastPushIndex + 1) {
    return yield* makeZerospinError('aggregate-agent-producer-index-invalid');
  }
  yield* prepareAggregateAdmission(tx, { ...command, pushIndex }, registered);
  yield* appendAggregateCommand(tx, { ...command, pushIndex });
  acknowledgeAgentNodeCommand(tx, agentName, pushIndex);
  return { agentVersion, acknowledgedPushIndex: pushIndex };
});
