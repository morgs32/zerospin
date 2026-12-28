import type { ISelectionBinding } from '@zerospin/core/models/selectionBinding';
import {
  getAggregateSelectionSubscriptions,
  getServiceSelectionSubscriptions,
} from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import type {
  IAggregateSelectionSubscription,
  IServiceSelectionSubscription,
} from '../../makeSelectionFanoutQueue/selectionEnrollment.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { makeCallerLifetime } from '../../SystemApi/makeCallerLifetime.js';

import {
  verifyAggregateSelection,
  verifyServiceSelection,
} from './verifySelectionOutcomes.js';

type IInstance = Pick<
  ISelectionBinding,
  'systemId' | 'aggregateName' | 'aggregateVersion' | 'aggregateId'
>;
type ISubscription =
  | IAggregateSelectionSubscription
  | IServiceSelectionSubscription;

/** Enrollment returns once recovery is armed. Cancellation after that releases
 * only the wait, even across the owner Worker boundary. */
function awaitAdmission<S extends ISubscription>(
  source: {
    subscribeSelection(
      subscription: S,
    ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
    catchupSelection(
      subscription: S,
      callerLifetime: ReadableStream<Uint8Array>,
    ): Promise<IRpcEnvelope<number, IZerospinErrorJson>>;
  },
  subscription: S,
) {
  return Effect.gen(function* () {
    yield* Effect.promise(() => source.subscribeSelection(subscription)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    return yield* Effect.promise(async signal => {
      using lifetime = makeCallerLifetime(signal);
      return await source.catchupSelection(subscription, lifetime.stream);
    }).pipe(Effect.flatMap(readRpcEnvelope));
  });
}

/** The Service consumes a single Aggregate instance's publication. */
export const initializeAggregateSelection = Effect.fn(
  'SystemRepo.initializeAggregateSelection',
)(function* (binding: ISelectionBinding) {
  const {
    systemId,
    aggregateName,
    aggregateId,
    aggregateVersion,
    serviceName,
    serviceVersion,
  } = binding;
  const source = yield* getAggregateVersionRepo({
    key: { systemId, aggregateName, aggregateId, aggregateVersion },
  });
  const subscriber = { systemId, serviceName, serviceVersion };
  const through = yield* awaitAdmission(source, { subscriber, binding });
  yield* verifyAggregateSelection({ binding, through });
});

/** The source Service selects profiles for the verified Aggregate ID. */
export const initializeServiceSelection = Effect.fn(
  'SystemRepo.initializeServiceSelection',
)(function* (binding: ISelectionBinding) {
  const {
    systemId,
    aggregateName,
    aggregateId,
    aggregateVersion,
    serviceName,
    serviceVersion,
  } = binding;
  const source = yield* getServiceVersionRepo({
    key: { systemId, serviceName, serviceVersion },
  });
  const subscriber = { systemId, aggregateName, aggregateId, aggregateVersion };
  const through = yield* awaitAdmission(source, { subscriber, binding });
  yield* verifyServiceSelection({ binding, through });
});

export function initializeInstanceSelections(
  system: ISystemSpec,
  key: IInstance,
) {
  const publications = getAggregateSelectionSubscriptions(system, key);
  const imports = getServiceSelectionSubscriptions(system, key);
  return Effect.all(
    [
      Effect.forEach(publications, initializeAggregateSelection, {
        concurrency: 8,
        discard: true,
      }),
      Effect.forEach(imports, initializeServiceSelection, {
        concurrency: 8,
        discard: true,
      }),
    ],
    { concurrency: 2, discard: true },
  );
}
