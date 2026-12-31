import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '../models/selectionBinding.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';

import type { ISystemSpec } from './types.ts';

type IAggregateKey = Pick<
  ISelectionBinding,
  'systemId' | 'aggregateName' | 'aggregateVersion' | 'aggregateId'
>;
type ISelectionRoute = Omit<ISelectionBinding, 'systemId' | 'aggregateId'>;

// A successor replays unchanged subscriptions from retained history. It is not a
// second subscriber just because it can still execute the same command.
function newSubscriptions<RELEASE extends IAggregateSpec | IServiceSpec>(
  releases: Readonly<Record<string, RELEASE>>,
  release: RELEASE,
) {
  const predecessor = release.branchFrom ?? release.rebuildFrom;
  const previous =
    predecessor === undefined ? undefined : releases[predecessor];
  const subscriptions = release.subscriptions ?? {};
  return Object.keys(subscriptions).flatMap(namespace => {
    const source = subscriptions[namespace];
    if (!source || isEqual(source, previous?.subscriptions?.[namespace])) {
      return [];
    }
    const { contracts: _, ...route } = source;
    return [{ ...route, namespace }];
  });
}

export function getAggregateSelectionConsumers(
  spec: ISystemSpec,
  source: Pick<IAggregateKey, 'aggregateName' | 'aggregateVersion'>,
) {
  const consumers: ISelectionRoute[] = [];
  for (const { releases } of Object.values(spec.services)) {
    for (const release of Object.values(releases)) {
      for (const declaration of newSubscriptions(releases, release)) {
        if (
          'aggregateName' in declaration &&
          declaration.aggregateName === source.aggregateName &&
          declaration.aggregateVersion === source.aggregateVersion
        ) {
          consumers.push({
            ...declaration,
            serviceName: release.name,
            serviceVersion: release.version,
          });
        }
      }
    }
  }
  return consumers;
}

export function getServiceSelectionConsumers(
  spec: ISystemSpec,
  source: Pick<ISelectionBinding, 'serviceName' | 'serviceVersion'>,
) {
  const consumers: ISelectionRoute[] = [];
  for (const { releases } of Object.values(spec.aggregates)) {
    for (const release of Object.values(releases)) {
      for (const declaration of newSubscriptions(releases, release)) {
        if (
          'serviceName' in declaration &&
          declaration.serviceName === source.serviceName &&
          declaration.serviceVersion === source.serviceVersion
        ) {
          consumers.push({
            ...declaration,
            aggregateName: release.name,
            aggregateVersion: release.version,
          });
        }
      }
    }
  }
  return consumers;
}

export function getAggregateSelectionSubscriptions(
  spec: ISystemSpec,
  key: IAggregateKey,
): ISelectionBinding[] {
  return getAggregateSelectionConsumers(spec, key).map(route => ({
    ...route,
    systemId: key.systemId,
    aggregateId: key.aggregateId,
  }));
}

export function getServiceSelectionSubscriptions(
  spec: ISystemSpec,
  key: IAggregateKey,
): ISelectionBinding[] {
  const { aggregateName, aggregateVersion, systemId, aggregateId } = key;
  const releases = spec.aggregates[aggregateName]?.releases;
  const release = releases?.[aggregateVersion];
  if (!release || !releases) return [];
  return newSubscriptions(releases, release).flatMap(source =>
    'serviceName' in source
      ? [{ ...source, systemId, aggregateName, aggregateVersion, aggregateId }]
      : [],
  );
}

export type ISelectionBindingCheck = {
  spec: ISystemSpec;
  key: IAggregateKey &
    Pick<ISelectionBinding, 'serviceName' | 'serviceVersion'>;
  binding: unknown;
};

/** Both sides resolve the same declaration using verified owner addresses.
 * A caller cannot select another Aggregate through the payload. */
function validateBinding(
  props: ISelectionBindingCheck,
  subscriptions: readonly ISelectionBinding[],
) {
  const { key, binding } = props;
  return Schema.decodeUnknownEffect(SelectionBindingSchema)(binding, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'selection-binding-invalid',
      prefix: 'Invalid Actor selection binding',
    }),
    Effect.flatMap(input =>
      requireDeclaredSelection({ key, binding: input, subscriptions }),
    ),
  );
}

// Delivery RPCs have already decoded the entire input. Recheck only the
// declaration and addresses in the synchronous Chain admission transaction.
export function requireDeclaredSelection(props: {
  key: ISelectionBindingCheck['key'];
  binding: ISelectionBinding;
  subscriptions: readonly ISelectionBinding[];
}) {
  const { key, binding, subscriptions } = props;
  const declared = subscriptions.find(
    candidate =>
      candidate.serviceName === key.serviceName &&
      candidate.serviceVersion === key.serviceVersion &&
      isEqual(candidate, binding),
  );
  return declared
    ? Effect.succeed(declared)
    : Effect.fail(makeZerospinError('selection-binding-mismatch'));
}

export function validateAggregateSelectionBinding(
  props: ISelectionBindingCheck,
) {
  const { spec, key } = props;
  return validateBinding(props, getAggregateSelectionSubscriptions(spec, key));
}

export function validateServiceSelectionBinding(props: ISelectionBindingCheck) {
  const { spec, key } = props;
  return validateBinding(props, getServiceSelectionSubscriptions(spec, key));
}
