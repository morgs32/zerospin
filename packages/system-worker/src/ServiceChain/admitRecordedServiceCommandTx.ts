import type { EncodedSystemServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import {
  aggregateCommandProducer,
  readRecordedServiceCommandAdmission,
  serviceCommandProducer,
  type IRecordedServicePosition,
} from './prepareRecordedServiceDelivery.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';

type IServiceOwner = { systemId: string; serviceName: string };

function acknowledgement(position: IRecordedServicePosition) {
  return {
    acknowledgedSourceIndex: position.sourceIndex,
    acknowledgedOperationIndex: position.operationIndex,
  };
}

/** Retain each independently delivered source position and its destination index. */
const admitOnce = Effect.fn('ServiceChain.admitRecordedOnce')(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    key: IServiceOwner;
    source: string;
    position: IRecordedServicePosition;
    command: typeof EncodedSystemServiceCommandSchema.Type;
  },
  registered: ISystemSpec | undefined,
) {
  const { key, source, position, command } = props;
  const table = serviceChainDbConfig.schema.recordedCommandAdmissions;
  const row = readRecordedServiceCommandAdmission(
    tx,
    source,
    position,
    command.id,
  );
  if (row !== undefined) {
    const retained =
      yield* serviceChainDbConfig.tables.recordedCommandAdmissions.decodeRow(
        row,
      );
    if (
      retained.commandId !== command.id ||
      retained.source !== source ||
      retained.sourceIndex !== position.sourceIndex ||
      retained.operationIndex !== position.operationIndex ||
      !isEqual(retained.command, command)
    ) {
      return yield* makeZerospinError('service-recorded-command-conflict');
    }
    return {
      ...acknowledgement(position),
      destinationIndex: retained.destinationIndex,
    };
  }
  if (command.serviceName !== key.serviceName) {
    return yield* makeZerospinError('service-command-scope-mismatch');
  }
  if (registered === undefined) {
    return yield* makeZerospinError('command-admission-contract-unavailable');
  }
  yield* checkAdmissionGrant(command, registered);
  const admitted = yield* appendServiceCommand(tx, command);
  const encoded =
    yield* serviceChainDbConfig.tables.recordedCommandAdmissions.encodeRow({
      commandId: command.id,
      source,
      ...position,
      command: yield* Schema.decodeUnknownEffect(Schema.Json)(command),
      destinationIndex: admitted.serviceIndex,
    });
  tx.insert(table).values(encoded).run();
  return {
    ...acknowledgement(position),
    destinationIndex: admitted.serviceIndex,
  };
});

/** Admit or deduplicate a recorded command from an AggregateChain. */
export const admitFromAggregateChainTx = makeTx(
  'ServiceChain.admitFromAggregateChain',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    key: IServiceOwner;
    source: typeof aggregateCommandProducer.schema.Type;
    position: IRecordedServicePosition;
    command: typeof EncodedSystemServiceCommandSchema.Type;
  },
  registered: ISystemSpec | undefined,
) {
  if (props.source.systemId !== props.key.systemId) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  return yield* admitOnce(
    tx,
    {
      key: props.key,
      source: aggregateCommandProducer.address(props.source),
      position: props.position,
      command: props.command,
    },
    registered,
  );
});

/** Admit or deduplicate a recorded command from a ServiceChain. */
export const admitFromServiceChainTx = makeTx(
  'ServiceChain.admitFromServiceChain',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  props: {
    key: IServiceOwner;
    source: IServiceOwner;
    position: IRecordedServicePosition;
    command: typeof EncodedSystemServiceCommandSchema.Type;
  },
  registered: ISystemSpec | undefined,
) {
  if (props.source.systemId !== props.key.systemId) {
    return yield* makeZerospinError('service-command-producer-mismatch');
  }
  return yield* admitOnce(
    tx,
    {
      key: props.key,
      source: serviceCommandProducer.address(props.source),
      position: props.position,
      command: props.command,
    },
    registered,
  );
});
