import { EncodedAgentServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import {
  acknowledgeAgentNodeCommand,
  readActiveProducerPosition,
} from '../agentNodeProducer/agentNodeProducerPosition.js';
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';
import { readExecutingSystemSpec } from '../workerConfiguration/workerConfiguration.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { type serviceChainDbConfig } from './serviceChainDbConfig.js';

/** Fence every admission and duplicate acknowledgement to its active installation. */
export const admitServiceAgentCommandTx = makeTx(
  'ServiceChain.admitFromServiceAgentNode',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    key: { systemId: string; serviceName: string };
    source: { systemId: string; serviceName: string; agentName: string };
    generation: number;
    producerIndex: number;
    command: typeof EncodedAgentServiceCommandSchema.Type;
  },
  registered?: ISystemSpec,
) {
  const source = yield* Schema.decodeUnknownEffect(
    Schema.Struct({
      systemId: Schema.NonEmptyString,
      serviceName: Schema.NonEmptyString,
      agentName: Schema.NonEmptyString,
    }),
  )(props.source, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-command-producer-invalid',
      prefix: 'Invalid Service Agent Node producer',
    }),
  );
  const producerIndex = yield* Schema.decodeUnknownEffect(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
    ),
  )(props.producerIndex).pipe(
    mapParseError({
      code: 'service-command-producer-invalid',
      prefix: 'Invalid Agent producer position',
    }),
  );
  if (
    source.systemId !== props.key.systemId ||
    source.serviceName !== props.key.serviceName
  ) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  const { generation } = props;
  const lastProducerIndex = yield* readActiveProducerPosition(
    tx,
    source.agentName,
    generation,
  );
  if (producerIndex <= lastProducerIndex) {
    return { generation, acknowledgedProducerIndex: lastProducerIndex };
  }
  if (producerIndex !== lastProducerIndex + 1) {
    return yield* makeZerospinError('service-agent-producer-index-mismatch');
  }
  const command = yield* Schema.decodeUnknownEffect(
    EncodedAgentServiceCommandSchema,
  )(props.command, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'service-produced-command-invalid',
      prefix: 'Invalid Agent Service command',
    }),
  );
  if (
    command.serviceName !== source.serviceName ||
    command.agentName !== source.agentName
  ) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  yield* checkAdmissionGrant(command, registered ?? readExecutingSystemSpec());
  yield* appendServiceCommand(tx, command);
  acknowledgeAgentNodeCommand(tx, source.agentName, producerIndex);
  return { generation, acknowledgedProducerIndex: producerIndex };
});
