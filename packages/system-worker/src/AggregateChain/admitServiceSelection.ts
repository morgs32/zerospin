import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import type { ISelectionInput } from '@zerospin/core/models/selectionInput';
import {
  getServiceSelectionBindings,
  requireDeclaredSelection,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  admitSelectionPrefix,
  findSelectionRetry,
  recordSelectionAssignment,
  validateSelectionPredecessor,
} from '../commandOperations/selectionAssignments.js';
import {
  aggregateSubscriptionUpdate,
  checkSelectionRetry,
  matchesPublisherSelection,
  type ServiceSelectionAssignmentsSchema,
  type ServiceSelectionBatchSchema,
} from '../commandOperations/selectionDelivery.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { serviceSelectionWhere } from '../makeSelectionFanoutQueue/selectionBindingColumns.js';

import type { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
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
    subscriptions: getServiceSelectionBindings(registered, address),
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

/*
 * Commit the command and source assignment together. A lost reply must
 * recover the original position and logical time even if no VersionRepo
 * has applied it yet. Recording either row alone would make a retry skip
 * the update or append it twice.
 */
const admitServiceSelectionTx = makeTx(
  'AggregateChain.admitServiceSelectionTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  props: {
    input: ISelectionInput;
    binding: ISelectionBinding;
    registered: ISystemSpec;
  },
) {
  const { input, binding, registered } = props;
  const admission = {
    db: tx,
    binding,
    input,
    streamWhere: serviceSelectionWhere,
  };
  // Awaiting the recovery permit can let another delivery commit first.
  const prior = yield* findSelectionRetry(admission);
  if (prior) return { assignment: { binding, ...prior }, retry: true };
  yield* validateSelectionPredecessor(admission);

  const { aggregateName, aggregateVersion } = binding;
  enrollPinnedAggregatePredecessors(
    tx,
    registered,
    aggregateName,
    aggregateVersion,
  );
  const admitted = yield* appendAggregateCommand(
    tx,
    aggregateSubscriptionUpdate(binding, input),
  );
  const position = {
    id: admitted.id,
    destinationIndex: admitted.aggregateIndex,
    sourceIndex: input.sourceIndex,
  };
  const assignment = { binding, ...position };
  recordSelectionAssignment({ tx, assignment, input });
  return { assignment, retry: false };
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
  const { input } = delivery;
  const binding = yield* requireServiceSelection(props);
  // An exact duplicate only needs retained evidence. Avoid arming a new
  // Chain recovery pass when there is no new command to commit.
  const prior = yield* findSelectionRetry({
    db,
    binding,
    input,
    streamWhere: serviceSelectionWhere,
  });
  const { assignment, retry } = prior
    ? { assignment: { binding, ...prior }, retry: true }
    : yield* admitServiceSelectionTx(db, {
        input,
        binding,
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
