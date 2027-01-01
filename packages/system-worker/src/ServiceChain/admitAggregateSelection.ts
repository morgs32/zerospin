import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import {
  getAggregateSelectionBindings,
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
  matchesPublisherSelection,
  serviceSubscriptionUpdate,
  type AggregateSelectionAssignmentsSchema,
  type AggregateSelectionBatchSchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { aggregateSelectionWhere } from '../makeSelectionFanoutQueue/selectionBindingColumns.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { readServiceCommand } from './readServiceCommand.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { serviceChainName } from './serviceChainName.js';

type IAdmission = {
  delivery: Omit<typeof AggregateSelectionBatchSchema.Type, 'inputs'> & {
    input: ISelectionInput;
  };
  key: typeof serviceChainName.keyCodec.Type;
  registered: ISystemSpec;
};

// Admission and assignment reads both recheck the source and Chain addresses
// against the consuming release's accepted declaration.
export const requireAggregateSelection = Effect.fn(
  'ServiceChain.requireAggregateSelection',
)(function* (
  props: Omit<IAdmission, 'delivery'> & {
    delivery:
      | IAdmission['delivery']
      | typeof AggregateSelectionAssignmentsSchema.Type;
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
    serviceVersion: delivery.binding.serviceVersion,
  };
  const binding = yield* requireDeclaredSelection({
    key: address,
    subscriptions: getAggregateSelectionBindings(registered, address),
    binding: delivery.binding,
  });
  if ('input' in delivery) {
    const publisher = registered.aggregates[binding.aggregateName];
    const actor =
      publisher?.actorVersions[binding.actorName]?.[binding.actorVersion];
    if (
      publisher?.releases[binding.aggregateVersion]?.actors[
        binding.actorName
      ] !== binding.actorVersion ||
      !matchesPublisherSelection(actor, delivery.input)
    ) {
      return yield* makeZerospinError('selection-binding-mismatch');
    }
  }
  return binding;
});

/*
 * Commit the command and source assignment together. A lost reply must
 * recover the original position and logical time even if no VersionRepo
 * has applied it yet. Recording either row alone would make a retry skip
 * the update or append it twice.
 */
const admitAggregateSelectionTx = makeTx(
  'ServiceChain.admitAggregateSelectionTx',
)(function* (tx: ITx<typeof serviceChainDbConfig>, props: IAdmission) {
  const { delivery } = props;
  const { input } = delivery;
  const binding = yield* requireAggregateSelection(props);
  const prior = yield* readSelectionPosition({
    tx,
    binding,
    input,
    streamWhere: aggregateSelectionWhere,
  });
  if (prior) return { assignment: { binding, ...prior }, retry: true };

  const admitted = yield* appendServiceCommand(
    tx,
    serviceSubscriptionUpdate(binding, input),
  );
  const position = {
    id: admitted.id,
    destinationIndex: admitted.serviceIndex,
    sourceIndex: input.sourceIndex,
  };
  tx.insert(serviceChainDbConfig.schema.selectionAssignments)
    .values({ ...binding, ...position })
    .run();
  return { assignment: { binding, ...position }, retry: false };
});

export const admitAggregateSelection = Effect.fn(
  'ServiceChain.admitAggregateSelection',
)(function* (
  props: IAdmission & {
    db: IDb<typeof serviceChainDbConfig>;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { db, commitWithRecovery, delivery, key, registered } = props;
  const { assignment, retry } = yield* admitAggregateSelectionTx(db, {
    delivery,
    key,
    registered,
  }).pipe(commitWithRecovery);
  if (retry) {
    const retained = yield* readServiceCommand({
      db,
      key,
      serviceIndex: assignment.destinationIndex,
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

/** Acknowledge only the contiguous prefix committed by ServiceChain. */
export const admitAggregateSelectionBatch = Effect.fn(
  'ServiceChain.admitAggregateSelectionBatch',
)(function* (
  props: Omit<Parameters<typeof admitAggregateSelection>[0], 'delivery'> & {
    delivery: typeof AggregateSelectionBatchSchema.Type;
  },
) {
  const {
    delivery: { source, binding, inputs },
    ...chain
  } = props;
  return yield* admitSelectionPrefix(inputs, input =>
    admitAggregateSelection({ ...chain, delivery: { source, binding, input } }),
  );
});
