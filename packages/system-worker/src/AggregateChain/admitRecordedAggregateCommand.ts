import type { RecordedAggregateInputSchema } from '@zerospin/core/contracts/CommandSchema';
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
import { recordedAuthority } from '../ownerOperations/validateReleaseAdmission.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';
import { readAggregateCommand } from './readAggregateCommand.js';

type IAggregateKey = {
  systemId: string;
  aggregateName: string;
  aggregateId: string;
};

type IRecordedDelivery = {
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  key: IAggregateKey;
  source: string;
  position: IRecordedPosition;
  command: typeof RecordedAggregateInputSchema.Type;
};

/** Recheck progress after remote validation, then advance the checkpoint with admission. */
const admitRecordedCommandTx = makeTx('AggregateChain.admitRecordedCommandTx')(
  function* (
    tx: ITx<typeof aggregateChainDbConfig>,
    props: Omit<IRecordedDelivery, 'commitWithRecovery'>,
    registered: ISystemSpec | undefined,
  ) {
    const { key, source, position, command } = props;
    const prior = readRecordedPosition(tx, source, position);
    if (prior) return yield* prior;
    if (
      command.aggregateName !== key.aggregateName ||
      command.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('aggregate-command-owner-mismatch');
    }
    if (!registered) {
      return yield* makeZerospinError('command-admission-contract-unavailable');
    }
    const recorded = {
      ...command,
      source,
      ...position,
      origin: 'recorded' as const,
    };
    const input = {
      ...recorded,
      ...(yield* recordedAuthority({ command: recorded, registered })),
    };
    yield* prepareAggregateAdmission(tx, input, registered);
    const admitted = yield* appendAggregateCommand(tx, input);
    const destinationIndex = admitted.aggregateIndex;
    writeRecordedPosition(tx, source, position, destinationIndex);
    return { destinationIndex, id: admitted.id };
  },
);

/** A retry may need published history. Read it after the SQLite transaction. */
export const admitRecordedAggregateCommand = Effect.fn(
  'AggregateChain.admitRecordedAggregateCommand',
)(function* (
  db: IDb<typeof aggregateChainDbConfig>,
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
  const retained = yield* readAggregateCommand({
    db,
    key,
    aggregateIndex: destinationIndex,
  });
  if (!retained) return yield* makeZerospinError('aggregate-history-missing');
  if (
    retained.kind !== 'actor' ||
    retained.origin !== 'recorded' ||
    retained.source !== source ||
    retained.sourceIndex !== position.sourceIndex ||
    retained.operationIndex !== position.operationIndex ||
    retained.aggregateId !== command.aggregateId ||
    retained.aggregateName !== command.aggregateName ||
    retained.aggregateVersion !== command.aggregateVersion ||
    retained.commandName !== command.commandName ||
    retained.contractVersion !== command.contractVersion ||
    retained.payload !== command.payload
  ) {
    return yield* makeZerospinError('aggregate-recorded-command-conflict');
  }
  return { ...acknowledgement, id: retained.id };
});
