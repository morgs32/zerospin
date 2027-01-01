import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { SelectionBindingSchema } from '@zerospin/core/models/selectionBinding';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import {
  getAggregateSelectionBindings,
  getServiceSelectionBindings,
  requireDeclaredSelection,
} from '@zerospin/core/system/selectionSubscriptions';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { getSystemSpec } from '../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';

import {
  aggregateSelectionWhere,
  serviceSelectionWhere,
} from './selectionBindingColumns.js';
import {
  enrollSelectionTx,
  readSelectionReadinessBound,
} from './selectionStorage.js';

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

// The caller names its initialization, never the position it must prove.
const initializationId = Schema.optionalKey(Schema.NonEmptyString);
const AggregateSubscription = Schema.Struct({
  subscriber: ServiceAddress,
  binding: SelectionBindingSchema,
  initializationId,
});
const ServiceSubscription = Schema.Struct({
  subscriber: AggregateAddress,
  binding: SelectionBindingSchema,
  initializationId,
});
export type IAggregateSelectionSubscription = typeof AggregateSubscription.Type;
export type IServiceSelectionSubscription = typeof ServiceSubscription.Type;

type ISubscriptionLookup = {
  getSystemSpec: typeof getSystemSpec;
  activate: () => Promise<void>;
};
type IEnrollment = {
  db: IDb;
  commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  readSourceIndex: (tx: ITx) => number;
  kv?: SyncKvStorage;
};

function captureReadiness(
  kv: SyncKvStorage | undefined,
  subscription: { initializationId?: string },
  publisherVersion: number,
) {
  const { initializationId } = subscription;
  if (initializationId === undefined) return undefined;
  if (!kv) {
    throw new Error('Selection readiness requires durable publisher storage');
  }
  return { kv, initializationId, publisherVersion };
}

export const catchupSelectionReadiness = Effect.fn('catchupSelectionReadiness')(
  function* (props: {
    kv: SyncKvStorage;
    subscription:
      | IAggregateSelectionSubscription
      | IServiceSelectionSubscription;
    binding: typeof SelectionBindingSchema.Type;
    publisherVersion: number;
  }) {
    const { kv, subscription, publisherVersion, binding } = props;
    const capture = captureReadiness(kv, subscription, publisherVersion);
    if (!capture) return undefined;
    const bound = readSelectionReadinessBound(binding, capture);
    if (!bound || bound.selectedThrough > bound.materializedThrough) {
      return yield* makeZerospinError('selection-outcome-missing');
    }
    return bound;
  },
);

// A deployed source knows only its own release. Resolve the subscriber's
// accepted declaration before taking the local alarm permit or opening SQL.
export const resolveAggregateSubscription = Effect.fn(
  'AggregateVersionRepo.resolveSubscription',
)(function* (
  props: ISubscriptionLookup & {
    key: typeof AggregateAddress.Type;
    subscription: IAggregateSelectionSubscription;
  },
) {
  const subscription = yield* Schema.decodeUnknownEffect(AggregateSubscription)(
    props.subscription,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'selection-binding-invalid',
      prefix: 'Invalid Aggregate selection subscription',
    }),
  );
  return yield* validateAggregateSubscription({ ...props, subscription });
});

export const validateAggregateSubscription = Effect.fn(
  'AggregateVersionRepo.validateSubscription',
)(function* (
  props: ISubscriptionLookup & {
    key: typeof AggregateAddress.Type;
    subscription: IAggregateSelectionSubscription;
  },
) {
  const { key, subscription, getSystemSpec, activate } = props;
  const { subscriber, binding } = subscription;
  if (subscriber.systemId !== key.systemId) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  const { serviceName, serviceVersion } = subscriber;
  const spec = yield* getSystemSpec(key.systemId, {
    subscriber: { serviceName, serviceVersion },
  });
  const address = { ...key, serviceName, serviceVersion };
  const declared = yield* requireDeclaredSelection({
    key: address,
    binding,
    subscriptions: getAggregateSelectionBindings(spec, address),
  });
  yield* Effect.promise(activate);
  return declared;
});

export const subscribeAggregateSelection = Effect.fn(
  'AggregateVersionRepo.subscribeSelection',
)(function* (
  props: ISubscriptionLookup &
    IEnrollment & {
      getRelease: () => IAnyAggregateRelease;
      key: typeof AggregateAddress.Type;
      subscription: IAggregateSelectionSubscription;
    },
) {
  const { db, commitWithRecovery, getRelease, readSourceIndex, kv, ...lookup } =
    props;
  const declared = yield* resolveAggregateSubscription(lookup);
  yield* commitWithRecovery(
    enrollSelectionTx(
      db,
      declared,
      getRelease(),
      readSourceIndex,
      aggregateSelectionWhere,
      captureReadiness(kv, lookup.subscription, lookup.key.aggregateVersion),
    ),
  );
});

export const resolveServiceSubscription = Effect.fn(
  'ServiceVersionRepo.resolveSubscription',
)(function* (
  props: ISubscriptionLookup & {
    key: typeof ServiceAddress.Type;
    subscription: IServiceSelectionSubscription;
  },
) {
  const subscription = yield* Schema.decodeUnknownEffect(ServiceSubscription)(
    props.subscription,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'selection-binding-invalid',
      prefix: 'Invalid Service selection subscription',
    }),
  );
  return yield* validateServiceSubscription({ ...props, subscription });
});

export const validateServiceSubscription = Effect.fn(
  'ServiceVersionRepo.validateSubscription',
)(function* (
  props: ISubscriptionLookup & {
    key: typeof ServiceAddress.Type;
    subscription: IServiceSelectionSubscription;
  },
) {
  const { key, subscription, getSystemSpec, activate } = props;
  const { subscriber, binding } = subscription;
  if (subscriber.systemId !== key.systemId) {
    return yield* makeZerospinError('selection-binding-mismatch');
  }
  // SystemRepo supplies the verified Aggregate address separately from the
  // offered binding. A copied binding cannot choose another Organization.
  const { aggregateName, aggregateVersion, aggregateId } = subscriber;
  const spec = yield* getSystemSpec(key.systemId, {
    subscriber: { aggregateName, aggregateVersion },
  });
  const address = { ...key, aggregateName, aggregateVersion, aggregateId };
  const declared = yield* requireDeclaredSelection({
    key: address,
    binding,
    subscriptions: getServiceSelectionBindings(spec, address),
  });
  yield* Effect.promise(activate);
  return declared;
});

export const subscribeServiceSelection = Effect.fn(
  'ServiceVersionRepo.subscribeSelection',
)(function* (
  props: ISubscriptionLookup &
    IEnrollment & {
      key: typeof ServiceAddress.Type;
      subscription: IServiceSelectionSubscription;
      getRelease: () => IAnyServiceRelease;
    },
) {
  const { db, commitWithRecovery, getRelease, readSourceIndex, kv, ...lookup } =
    props;
  const declared = yield* resolveServiceSubscription(lookup);
  yield* commitWithRecovery(
    enrollSelectionTx(
      db,
      declared,
      getRelease(),
      readSourceIndex,
      serviceSelectionWhere,
      captureReadiness(kv, lookup.subscription, lookup.key.serviceVersion),
    ),
  );
});
