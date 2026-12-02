import type { EncodedAgentAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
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

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';

/** Fence every admission and duplicate acknowledgement to its active installation. */
export const admitAggregateAgentCommandTx = makeTx(
  'AggregateChain.admitAggregateAgentCommandTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    source: {
      systemId: string;
      aggregateName: string;
      aggregateId: string;
      agentName: string;
    };
    registered?: ISystemSpec | undefined;
    pushIndex: number;
    command: typeof EncodedAgentAggregateCommandSchema.Type;
    key: { systemId: string; aggregateName: string; aggregateId: string };
  },
) {
  const { source, pushIndex, command, key } = props;
  if (
    source.systemId !== key.systemId ||
    source.aggregateName !== key.aggregateName ||
    source.aggregateId !== key.aggregateId ||
    command.agentName !== source.agentName ||
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-producer-binding-invalid');
  }
  const { agentVersion } = props.command;
  const lastPushIndex = yield* readActiveProducerPosition(
    tx,
    source.agentName,
    agentVersion,
  );
  if (pushIndex <= lastPushIndex) {
    return { agentVersion, acknowledgedPushIndex: lastPushIndex };
  }
  if (pushIndex !== lastPushIndex + 1) {
    return yield* makeZerospinError('aggregate-agent-producer-index-invalid');
  }
  yield* checkAdmissionGrant(
    command,
    props.registered ?? readExecutingSystemSpec(),
  );
  yield* appendAggregateCommand(tx, command);
  acknowledgeAgentNodeCommand(tx, source.agentName, pushIndex);
  return { agentVersion, acknowledgedPushIndex: pushIndex };
});
