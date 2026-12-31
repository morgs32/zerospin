import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import {
  getServiceSelectionSubscriptions,
  requireDeclaredSelection,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  admitSelectionPrefix,
  readSelectionPosition,
} from '../commandOperations/selectionAssignments.js';
import {
  checkSelectionRetry,
  encodeSelectionPayload,
  matchesPublisherSelection,
  resolveSelectionCommand,
  type ServiceSelectionAssignmentsSchema,
  type ServiceSelectionBatchSchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import type { aggregateChainName } from './aggregateChainName.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { enrollPinnedAggregatePredecessors } from './enrollAggregateRelease.js';
import { readAggregateCommand } from './readAggregateCommand.js';

type IAdmission = {
  delivery: Pick<
    typeof ServiceSelectionBatchSchema.Type,
    'binding' | 'source'
  > & {
    input: ISelectionInput;
  };
  key: typeof aggregateChainName.keyCodec.Type;
  registered: ISystemSpec;
};

// Admission and assignment reads both recheck the source and Chain addresses
// against the consuming release's accepted declaration.
export const requireServiceSelection = Effect.fn(
  'AggregateChain.requireServiceSelection',
)(function* (
  props: Omit<IAdmission, 'delivery'> & {
    delivery:
      | IAdmission['delivery']
      | typeof ServiceSelectionAssignmentsSchema.Type;
  },
) {
  const { delivery, key, registered } = props;
  const { source } = delivery;
  if (source.systemId !== key.systemId) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const address = {
    ...source,
    ...key,
    aggregateVersion: delivery.binding.aggregateVersion,
  };
  const binding = yield* requireDeclaredSelection({
    key: address,
    subscriptions: getServiceSelectionSubscriptions(registered, address),
    binding: delivery.binding,
  });
  if ('input' in delivery) {
    const publisher = registered.services[binding.serviceName];
    const actor =
      publisher?.actorVersions[binding.actorName]?.[binding.actorVersion];
    if (
      publisher?.releases[binding.serviceVersion]?.actors[binding.actorName] !==
        binding.actorVersion ||
      !matchesPublisherSelection(actor, delivery.input)
    ) {
      return yield* makeZerospinError('selection-binding-mismatch');
    }
  }
  return binding;
});

// Racing offers serialize here after recovery is armed.
const admitServiceSelectionTx = makeTx(
  'AggregateChain.admitServiceSelectionTx',
)(function* (tx: ITx<typeof aggregateChainDbConfig>, props: IAdmission) {
  const { delivery, registered } = props;
  const { input } = delivery;
  const binding = yield* requireServiceSelection(props);
  const prior = yield* readSelectionPosition({ tx, binding, input });
  if (prior) return { assignment: { binding, ...prior }, retry: true };

  const { aggregateName, aggregateVersion, aggregateId } = binding;
  const selectionCommand = yield* resolveSelectionCommand({
    consumer: registered.aggregates[aggregateName],
    version: aggregateVersion,
    namespace: binding.namespace,
  });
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
    kind: 'system',
    origin: 'selection',
    ...selectionCommand,
    sourceIndex: input.sourceIndex,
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
  if (retry) {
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

export const admitServiceSelectionBatch = Effect.fn(
  'AggregateChain.admitServiceSelectionBatch',
)(function* (
  props: Omit<Parameters<typeof admitServiceSelection>[0], 'delivery'> & {
    delivery: typeof ServiceSelectionBatchSchema.Type;
  },
) {
  const {
    delivery: { source, binding, inputs },
    ...chain
  } = props;
  return yield* admitSelectionPrefix(inputs, input =>
    admitServiceSelection({ ...chain, delivery: { source, binding, input } }),
  );
});
