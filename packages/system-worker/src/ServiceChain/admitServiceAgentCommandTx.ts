import type { AgentServiceSubmissionSchema } from '@zerospin/core/contracts/CommandSchema';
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
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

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
    published?: IServiceCommandOccurrence;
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
    const { commands } = serviceChainDbConfig.schema;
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
      ? readServiceCommandOccurrence(row, key)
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
      retained.serviceVersion !== command.serviceVersion ||
      retained.commandName !== command.commandName ||
      retained.contractVersion !== command.contractVersion ||
      retained.payload !== command.payload
    ) {
      return yield* makeZerospinError('node-admission-conflict');
    }
    return { agentVersion, acknowledgedPushIndex: lastPushIndex };
  }
  if (pushIndex !== lastPushIndex + 1) {
    return yield* makeZerospinError('service-agent-producer-index-mismatch');
  }
  if (registered === undefined) {
    return yield* makeZerospinError('command-admission-contract-unavailable');
  }
  const scheduled = { ...command, origin: 'scheduled' as const, pushIndex };
  yield* checkAdmissionGrant({
    command: scheduled,
    systemSpec: registered,
  });
  yield* appendServiceCommand(tx, scheduled);
  acknowledgeAgentNodeCommand(tx, source.agentName, pushIndex);
  return { agentVersion, acknowledgedPushIndex: pushIndex };
});
