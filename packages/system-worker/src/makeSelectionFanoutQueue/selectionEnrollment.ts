import type { IDb } from '@zerospin/core/drizzle/types';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  validateAggregateSelectionBinding,
  validateServiceSelectionBinding,
} from '@zerospin/core/system/selectionSubscriptions';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { getSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import { enrollSelectionTx } from './selectionStorage.js';

const {
  systemId,
  aggregateName,
  aggregateVersion,
  aggregateId,
  serviceName,
  serviceVersion,
} = SelectionBindingSchema.fields;
const AggregateAddress = Schema.Struct({
  systemId,
  aggregateName,
  aggregateVersion,
  aggregateId,
});
const ServiceAddress = Schema.Struct({ systemId, serviceName, serviceVersion });

export type IAggregateSelectionSubscription = {
  subscriber: typeof ServiceAddress.Type;
  binding: ISelectionBinding;
};
export type IServiceSelectionSubscription = {
  subscriber: typeof AggregateAddress.Type;
  binding: ISelectionBinding;
};
type ISubscriptionLookup = {
  getSystemSpec: typeof getSystemSpec;
  activate: () => Promise<void>;
};
type IEnrollment = {
  db: IDb;
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
};

// A deployed source knows only its own release. Resolve the subscriber's
// accepted declaration before taking the local alarm permit or opening SQL.
export const resolveAggregateSubscription = Effect.fn(
  'AggregateVersionRepo.resolveSubscription',
)(function* (
  props: ISubscriptionLookup &
    IAggregateSelectionSubscription & { key: typeof AggregateAddress.Type },
) {
  const { key, subscriber, binding, getSystemSpec, activate } = props;
  if (
    !Schema.is(ServiceAddress)(subscriber) ||
    subscriber.systemId !== key.systemId
  ) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const { serviceName, serviceVersion } = subscriber;
  const spec = yield* getSystemSpec(key.systemId, {
    serviceName,
    serviceVersion,
  });
  const declared = yield* validateAggregateSelectionBinding({
    spec,
    key: { ...key, serviceName, serviceVersion },
    binding,
  });
  yield* Effect.promise(activate);
  return declared;
});

export const subscribeAggregateSelection = Effect.fn(
  'AggregateVersionRepo.subscribeSelection',
)(function* (
  props: ISubscriptionLookup &
    IEnrollment &
    IAggregateSelectionSubscription & { key: typeof AggregateAddress.Type },
) {
  const declared = yield* resolveAggregateSubscription(props);
  yield* props.commitWithRecovery(enrollSelectionTx(props.db, declared));
});

export const resolveServiceSubscription = Effect.fn(
  'ServiceVersionRepo.resolveSubscription',
)(function* (
  props: ISubscriptionLookup &
    IServiceSelectionSubscription & { key: typeof ServiceAddress.Type },
) {
  const { key, subscriber, binding, getSystemSpec, activate } = props;
  if (
    !Schema.is(AggregateAddress)(subscriber) ||
    subscriber.systemId !== key.systemId
  ) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  // SystemRepo supplies the verified Aggregate address separately from the
  // offered binding. A copied binding cannot choose another Organization.
  const { aggregateName, aggregateVersion, aggregateId } = subscriber;
  const spec = yield* getSystemSpec(key.systemId, {
    aggregateName,
    aggregateVersion,
  });
  const declared = yield* validateServiceSelectionBinding({
    spec,
    key: { ...key, aggregateName, aggregateVersion, aggregateId },
    binding,
  });
  yield* Effect.promise(activate);
  return declared;
});

export const subscribeServiceSelection = Effect.fn(
  'ServiceVersionRepo.subscribeSelection',
)(function* (
  props: ISubscriptionLookup &
    IEnrollment &
    IServiceSelectionSubscription & { key: typeof ServiceAddress.Type },
) {
  const declared = yield* resolveServiceSubscription(props);
  yield* props.commitWithRecovery(enrollSelectionTx(props.db, declared));
});
