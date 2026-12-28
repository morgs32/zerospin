import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { selectionCommandName } from '@zerospin/core/models/selectionInput';
import {
  getServiceSelectionSubscriptions,
  requireDeclaredSelection,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { readSelectionPosition } from '../commandOperations/selectionAssignments.js';
import {
  checkSelectionRetry,
  encodeSelectionPayload,
  matchesPublication,
  type ServiceSelectionDeliverySchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import type { aggregateChainName } from './aggregateChainName.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { enrollPinnedAggregatePredecessors } from './enrollAggregateRelease.js';
import { readAggregateCommand } from './readAggregateCommand.js';

type IAdmission = {
  delivery: typeof ServiceSelectionDeliverySchema.Type;
  key: typeof aggregateChainName.keyCodec.Type;
  registered: ISystemSpec;
};

// Admission and assignment reads both recheck the source and Chain addresses
// against the consuming release's accepted declaration.
export function requireServiceSelection(
  props: Omit<IAdmission, 'delivery'> & {
    delivery: Pick<IAdmission['delivery'], 'source' | 'binding'>;
  },
) {
  const { delivery, key, registered } = props;
  const { source } = delivery;
  if (source.systemId !== key.systemId) {
    return Effect.fail(makeZerospinError('selection-binding-mismatch'));
  }
  const address = {
    ...source,
    ...key,
    aggregateVersion: delivery.binding.aggregateVersion,
  };
  return requireDeclaredSelection({
    key: address,
    subscriptions: getServiceSelectionSubscriptions(registered, address),
    binding: delivery.binding,
  });
}

// Racing offers serialize here after recovery is armed.
const admitServiceSelectionTx = makeTx(
  'AggregateChain.admitServiceSelectionTx',
)(function* (tx: ITx<typeof aggregateChainDbConfig>, props: IAdmission) {
  const { delivery, registered } = props;
  const { input } = delivery;
  const binding = yield* requireServiceSelection(props);
  const actor =
    registered.services[binding.serviceName]?.actorVersions[
      binding.actorName
    ]?.[binding.actorVersion];
  if (!matchesPublication(actor, input)) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const prior = yield* readSelectionPosition({ tx, binding, input });
  if (prior) return { assignment: { binding, ...prior }, retry: true };

  const { aggregateName, aggregateVersion, aggregateId } = binding;
  const consumer = registered.aggregates[aggregateName];
  const release = consumer?.releases[aggregateVersion];
  const actorVersion = release?.actors.system;
  const commandName = selectionCommandName(binding.namespace);
  if (
    actorVersion === undefined ||
    release?.contracts[commandName] !== 1 ||
    consumer?.actorVersions.system?.[actorVersion]?.contracts[commandName] !== 1
  ) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  const payload = yield* encodeSelectionPayload(binding, input);
  enrollPinnedAggregatePredecessors(
    tx,
    registered,
    aggregateName,
    aggregateVersion,
  );
  const admitted = yield* appendAggregateCommand(tx, {
    aggregateName,
    aggregateVersion,
    aggregateId,
    kind: 'actor',
    origin: 'selection',
    actorName: 'system',
    actorVersion,
    sourceIndex: input.sourceIndex,
    commandName,
    contractVersion: 1,
    payload,
  });
  const position = {
    id: admitted.id,
    destinationIndex: admitted.aggregateIndex,
    sourceIndex: input.sourceIndex,
  };
  tx.insert(aggregateChainDbConfig.schema.selectionAssignments)
    .values({ ...binding, ...position })
    .run();
  return { assignment: { binding, ...position }, retry: false };
});

export const admitServiceSelection = Effect.fn(
  'AggregateChain.admitServiceSelection',
)(function* (
  props: IAdmission & {
    db: IDb<typeof aggregateChainDbConfig>;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { db, commitWithRecovery, delivery, key, registered } = props;
  const { assignment, retry } = yield* admitServiceSelectionTx(db, {
    delivery,
    key,
    registered,
  }).pipe(commitWithRecovery);
  if (retry && delivery.input._tag === 'Delta') {
    const retained = yield* readAggregateCommand({
      db,
      key,
      aggregateIndex: assignment.destinationIndex,
    });
    yield* checkSelectionRetry({
      binding: assignment.binding,
      id: assignment.id,
      input: delivery.input,
      retained,
    });
  }
  return assignment;
});
