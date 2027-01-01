import type { AgentAggregateSubmissionSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import {
  acknowledgeAgentNodeCommand,
  readActiveProducerPosition,
} from '../agentNodeProducer/agentNodeProducerPosition.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';
import type { IAdmittedAggregateCommand } from './types.js';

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
    published?: IAdmittedAggregateCommand;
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
    const { commands } = aggregateChainDbConfig.schema;
    const row = tx
      .select()
      .from(commands)
      .where(
        and(
          eq(commands.agentName, command.agentName),
          eq(commands.agentVersion, agentVersion),
          eq(commands.pushIndex, pushIndex),
        ),
      )
      .get();
    const retained = row
      ? readAdmittedAggregateCommand(row, key)
      : props.published;
    if (!retained) {
      return yield* Effect.fail({ _tag: 'ReadPublishedAgentPush' as const });
    }
    if (
      retained.origin !== 'scheduled' ||
      !('agentName' in retained) ||
      retained.agentVersion !== agentVersion ||
      retained.agentName !== command.agentName ||
      retained.pushIndex !== pushIndex ||
      retained.aggregateVersion !== command.aggregateVersion ||
      retained.commandName !== command.commandName ||
      retained.contractVersion !== command.contractVersion ||
      retained.payload !== command.payload
    ) {
      return yield* makeZerospinError('node-admission-conflict');
    }
    return { agentVersion, acknowledgedPushIndex: lastPushIndex };
  }
  if (pushIndex !== lastPushIndex + 1) {
    return yield* makeZerospinError('aggregate-agent-producer-index-invalid');
  }
  const scheduled = { ...command, origin: 'scheduled' as const, pushIndex };
  yield* prepareAggregateAdmission(tx, scheduled, registered);
  yield* appendAggregateCommand(tx, scheduled);
  acknowledgeAgentNodeCommand(tx, agentName, pushIndex);
  return { agentVersion, acknowledgedPushIndex: pushIndex };
});
