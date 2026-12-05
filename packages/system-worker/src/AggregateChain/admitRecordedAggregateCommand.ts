import type { DirectSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import type { IRecordedPosition } from '../commandOperations/recordedCommandProducer.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';
import { readAggregateCommand } from './readAggregateCommand.js';

type IAggregateKey = {
  systemId: string;
  aggregateName: string;
  aggregateId: string;
};
export function readRecordedAggregateCommandAdmission(
  db: Pick<ITx<typeof aggregateChainDbConfig>, 'select'>,
  source: string,
  position: IRecordedPosition,
) {
  const table = aggregateChainDbConfig.schema.recordedCommandAdmissions;
  return db
    .select()
    .from(table)
    .where(
      and(
        eq(table.source, source),
        eq(table.sourceIndex, position.sourceIndex),
        eq(table.operationIndex, position.operationIndex),
      ),
    )
    .get();
}

type IRecordedDelivery = {
  key: IAggregateKey;
  source: string;
  position: IRecordedPosition;
  command: typeof DirectSystemAggregateCommandSchema.Type;
};

/** Resolve the source position and append only when the mapping is absent. */
const admitRecordedCommandTx = makeTx('AggregateChain.admitRecordedCommandTx')(
  function* (
    tx: ITx<typeof aggregateChainDbConfig>,
    props: IRecordedDelivery,
    registered: ISystemSpec | undefined,
  ) {
    const { key, source, position, command } = props;
    const mapped = readRecordedAggregateCommandAdmission(tx, source, position);
    if (mapped) return { destinationIndex: mapped.destinationIndex, id: null };
    if (
      command.aggregateName !== key.aggregateName ||
      command.aggregateId !== key.aggregateId
    ) {
      return yield* makeZerospinError('aggregate-command-owner-mismatch');
    }
    yield* prepareAggregateAdmission(tx, command, registered);
    const admitted = yield* appendAggregateCommand(tx, command);
    const destinationIndex = admitted.aggregateIndex;
    tx.insert(aggregateChainDbConfig.schema.recordedCommandAdmissions)
      .values({ source, ...position, destinationIndex })
      .run();
    return { destinationIndex, id: admitted.id };
  },
);

/** A mapped retry may need published history. Read it after the SQLite transaction. */
export const admitRecordedAggregateCommand = Effect.fn(
  'AggregateChain.admitRecordedAggregateCommand',
)(function* (
  db: IDb<typeof aggregateChainDbConfig>,
  props: IRecordedDelivery,
  registered: ISystemSpec | undefined,
) {
  const { command, position } = props;
  const { destinationIndex, id } = yield* admitRecordedCommandTx(
    db,
    props,
    registered,
  );
  const acknowledgement = {
    acknowledgedSourceIndex: position.sourceIndex,
    acknowledgedOperationIndex: position.operationIndex,
    destinationIndex,
  };
  if (id !== null) return { ...acknowledgement, id };
  const retained = yield* readAggregateCommand({
    db,
    key: props.key,
    aggregateIndex: destinationIndex,
  });
  if (!retained) return yield* makeZerospinError('aggregate-history-missing');
  if (
    retained.kind !== 'system' ||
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
