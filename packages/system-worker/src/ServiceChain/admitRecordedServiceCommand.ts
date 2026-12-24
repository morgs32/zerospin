import type { DirectSystemServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  readRecordedPosition,
  writeRecordedPosition,
  type IRecordedPosition,
} from '../commandOperations/recordedCommandProducer.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { readServiceCommand } from './readServiceCommand.js';
import type { serviceChainDbConfig } from './serviceChainDbConfig.js';

type IServiceKey = { systemId: string; serviceName: string };

type IRecordedDelivery = {
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  key: IServiceKey;
  source: string;
  position: IRecordedPosition;
  command: typeof DirectSystemServiceCommandSchema.Type;
};

/** Recheck progress after remote validation, then advance the checkpoint with admission. */
const admitRecordedCommandTx = makeTx('ServiceChain.admitRecordedCommandTx')(
  function* (
    tx: ITx<typeof serviceChainDbConfig>,
    props: Omit<IRecordedDelivery, 'commitWithRecovery'>,
    registered: ISystemSpec | undefined,
  ) {
    const { key, source, position, command } = props;
    const prior = readRecordedPosition(tx, source, position);
    if (prior) return yield* prior;
    if (command.serviceName !== key.serviceName) {
      return yield* makeZerospinError('service-command-scope-mismatch');
    }
    if (!registered) {
      return yield* makeZerospinError('command-admission-contract-unavailable');
    }
    yield* checkAdmissionGrant({ command, systemSpec: registered });
    const admitted = yield* appendServiceCommand(tx, command);
    const destinationIndex = admitted.serviceIndex;
    writeRecordedPosition(tx, source, position, destinationIndex);
    return { destinationIndex, id: admitted.id };
  },
);

/** A retry may need published history. Read it after the SQLite transaction. */
export const admitRecordedServiceCommand = Effect.fn(
  'ServiceChain.admitRecordedServiceCommand',
)(function* (
  db: IDb<typeof serviceChainDbConfig>,
  props: IRecordedDelivery,
  registered: ISystemSpec | undefined,
) {
  const { command, position, key, source, commitWithRecovery } = props;
  const { destinationIndex, id } = yield* admitRecordedCommandTx(
    db,
    { command, position, key, source },
    registered,
  ).pipe(commitWithRecovery);
  const acknowledgement = {
    acknowledgedSourceIndex: position.sourceIndex,
    acknowledgedOperationIndex: position.operationIndex,
    destinationIndex,
  };
  if (id !== null) return { ...acknowledgement, id };
  const retained = yield* readServiceCommand(db, key, destinationIndex);
  if (!retained) {
    return yield* makeZerospinError('service-admitted-history-missing');
  }
  if (
    retained.kind !== 'system' ||
    retained.serviceName !== command.serviceName ||
    retained.serviceVersion !== command.serviceVersion ||
    retained.commandName !== command.commandName ||
    retained.contractVersion !== command.contractVersion ||
    retained.payload !== command.payload
  ) {
    return yield* makeZerospinError('service-recorded-command-conflict');
  }
  return { ...acknowledgement, id: retained.id };
});
