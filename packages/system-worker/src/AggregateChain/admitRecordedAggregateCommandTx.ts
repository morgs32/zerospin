import { EncodedSystemAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq, or } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { prepareAggregateAdmission } from './prepareAggregateAdmission.js';

type IAggregateKey = {
  systemId: string;
  aggregateName: string;
  aggregateId: string;
};
type IDeliveryPosition = { sourceIndex: number; operationIndex: number };

export function recordedAggregateSource(source: IAggregateKey) {
  return JSON.stringify([
    source.systemId,
    source.aggregateName,
    source.aggregateId,
  ]);
}

export function recordedServiceSource(source: {
  systemId: string;
  serviceName: string;
}) {
  return JSON.stringify([source.systemId, source.serviceName]);
}

export function readRecordedAggregateCommandAdmission(
  db: Pick<ITx<typeof aggregateChainDbConfig>, 'select'>,
  source: string,
  position: IDeliveryPosition,
  commandId: string,
) {
  const table = aggregateChainDbConfig.schema.recordedCommandAdmissions;
  return db
    .select()
    .from(table)
    .where(
      or(
        eq(table.commandId, commandId),
        and(
          eq(table.source, source),
          eq(table.sourceIndex, position.sourceIndex),
          eq(table.operationIndex, position.operationIndex),
        ),
      ),
    )
    .get();
}

/** Retain each independently delivered source position and its destination index. */
const admitOnce = Effect.fn('AggregateChain.admitRecordedOnce')(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    key: IAggregateKey;
    source: string;
    position: IDeliveryPosition;
    command: unknown;
  },
  registered: ISystemSpec | undefined,
) {
  const { key, source, position } = props;
  const command = yield* Schema.decodeUnknownEffect(
    EncodedSystemAggregateCommandSchema,
  )(props.command, { onExcessProperty: 'error' });
  const table = aggregateChainDbConfig.schema.recordedCommandAdmissions;
  const row = readRecordedAggregateCommandAdmission(
    tx,
    source,
    position,
    command.id,
  );
  if (row !== undefined) {
    const retained =
      yield* aggregateChainDbConfig.tables.recordedCommandAdmissions.decodeRow(
        row,
      );
    if (
      retained.commandId !== command.id ||
      retained.source !== source ||
      retained.sourceIndex !== position.sourceIndex ||
      retained.operationIndex !== position.operationIndex ||
      !isEqual(retained.command, command)
    ) {
      return yield* makeZerospinError('aggregate-recorded-command-conflict');
    }
    return {
      acknowledgedSourceIndex: position.sourceIndex,
      acknowledgedOperationIndex: position.operationIndex,
      destinationIndex: retained.destinationIndex,
    };
  }
  if (
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId
  ) {
    return yield* makeZerospinError('aggregate-command-owner-mismatch');
  }
  yield* prepareAggregateAdmission(tx, command, registered);
  const admitted = yield* appendAggregateCommand(tx, command);
  const encoded =
    yield* aggregateChainDbConfig.tables.recordedCommandAdmissions.encodeRow({
      commandId: command.id,
      source,
      ...position,
      command: yield* Schema.decodeUnknownEffect(Schema.Json)(command),
      destinationIndex: admitted.aggregateIndex,
    });
  tx.insert(table).values(encoded).run();
  return {
    acknowledgedSourceIndex: position.sourceIndex,
    acknowledgedOperationIndex: position.operationIndex,
    destinationIndex: admitted.aggregateIndex,
  };
});

/** Admit or deduplicate a recorded command from an AggregateChain. */
export const admitFromAggregateChainTx = makeTx(
  'AggregateChain.admitFromAggregateChainTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    source: IAggregateKey;
    position: IDeliveryPosition;
    command: unknown;
    key: IAggregateKey;
  },
  registered: ISystemSpec | undefined,
) {
  const { source, position, command, key } = props;
  if (source.systemId !== key.systemId) {
    return yield* makeZerospinError('aggregate-producer-binding-invalid');
  }
  return yield* admitOnce(
    tx,
    {
      key,
      source: recordedAggregateSource(source),
      position,
      command,
    },
    registered,
  );
});

/** Admit or deduplicate a recorded command from a ServiceChain. */
export const admitFromServiceChainTx = makeTx(
  'AggregateChain.admitFromServiceChainTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    source: { systemId: string; serviceName: string };
    position: IDeliveryPosition;
    command: unknown;
    key: IAggregateKey;
  },
  registered: ISystemSpec | undefined,
) {
  const { source, position, command, key } = props;
  if (source.systemId !== key.systemId) {
    return yield* makeZerospinError('aggregate-producer-binding-invalid');
  }
  return yield* admitOnce(
    tx,
    {
      key,
      source: recordedServiceSource(source),
      position,
      command,
    },
    registered,
  );
});
