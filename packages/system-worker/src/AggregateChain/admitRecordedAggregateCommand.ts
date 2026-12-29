import type { RecordedAggregateInputSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  checkRecordedGrant,
  readRecordedPosition,
  writeRecordedPosition,
  type IRecordedAdmissionEvidence,
  type IRecordedPosition,
} from '../commandOperations/recordedCommandProducer.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { recordedAuthority } from '../ownerOperations/validateReleaseAdmission.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { enrollPinnedAggregatePredecessors } from './enrollAggregateRelease.js';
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
    evidence: IRecordedAdmissionEvidence | undefined,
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
    if (!evidence) {
      return yield* makeZerospinError('command-admission-contract-unavailable');
    }
    const grant = yield* checkRecordedGrant({
      evidence,
      binding: { destination: key, source, position, command },
      authority: recordedAuthority,
    });
    if ('_tag' in grant) return grant;
    enrollPinnedAggregatePredecessors(
      tx,
      grant.registered,
      command.aggregateName,
      command.aggregateVersion,
    );
    const admitted = yield* appendAggregateCommand(tx, grant.input);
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
  evidence: IRecordedAdmissionEvidence | undefined,
) {
  const { command, position, key, source, commitWithRecovery } = props;
  const decision = yield* admitRecordedCommandTx(
    db,
    { command, position, key, source },
    evidence,
  ).pipe(commitWithRecovery);
  if ('_tag' in decision) return decision;
  const { destinationIndex, id } = decision;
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
    retained.aggregateIndex !== destinationIndex ||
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
