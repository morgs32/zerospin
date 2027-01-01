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

function declaredSubscriptions(release: IAggregateSpec | IServiceSpec) {
  const subscriptions = release.subscriptions ?? {};
  return Object.keys(subscriptions).flatMap(namespace => {
    const source = subscriptions[namespace];
    if (!source) return [];
    const { contracts: _, ...route } = source;
    return [{ ...route, namespace }];
  });
}

// Choose one route per publisher selection and destination Chain in this
// catalog. Previously accepted catalogs can choose a different route, so the
// publisher and destination Chain also resolve the stable stored stream.
function hasEarlierEnrollment(
  releases: Readonly<Record<string, IAggregateSpec | IServiceSpec>>,
  { version, subscriptions }: IAggregateSpec | IServiceSpec,
  namespace: string,
) {
  return Object.values(releases).some(
    other =>
      other.version < version &&
      isEqual(other.subscriptions?.[namespace], subscriptions?.[namespace]),
  );
}

export function getAggregateSelectionConsumers(
  spec: ISystemSpec,
  source: Pick<IAggregateKey, 'aggregateName' | 'aggregateVersion'>,
) {
  const consumers: ISelectionRoute[] = [];
  for (const { releases } of Object.values(spec.services)) {
    for (const release of Object.values(releases)) {
      for (const declaration of declaredSubscriptions(release)) {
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

export function getAggregateSelectionSubscriptions(
  spec: ISystemSpec,
  key: IAggregateKey,
): ISelectionBinding[] {
  return getAggregateSelectionConsumers(spec, key)
    .filter(({ serviceName, serviceVersion, namespace }) => {
      const releases = spec.services[serviceName]!.releases;
      return !hasEarlierEnrollment(
        releases,
        releases[serviceVersion]!,
        namespace,
      );
    })
    .map(route => ({
      ...route,
      systemId: key.systemId,
      aggregateId: key.aggregateId,
    }));
}

export function getServiceSelectionSubscriptions(
  spec: ISystemSpec,
  key: IAggregateKey,
): ISelectionBinding[] {
  const { aggregateName, aggregateVersion } = key;
  const releases = spec.aggregates[aggregateName]?.releases;
  const release = releases?.[aggregateVersion];
  if (!release || !releases) return [];
  return getServiceSelectionBindings(spec, key).filter(
    ({ namespace }) => !hasEarlierEnrollment(releases, release, namespace),
  );
}

/** Resolve the exact verified publishers declared by one consumer release. */
export function getServiceSelectionBindings(
  spec: ISystemSpec,
  key: IAggregateKey,
): ISelectionBinding[] {
  const { systemId, aggregateName, aggregateVersion, aggregateId } = key;
  const release = spec.aggregates[aggregateName]?.releases[aggregateVersion];
  if (!release) return [];
  return declaredSubscriptions(release).flatMap(source =>
    'serviceName' in source
      ? [{ ...source, systemId, aggregateName, aggregateVersion, aggregateId }]
      : [],
  );
}

export function getAggregateSelectionBindings(
  spec: ISystemSpec,
  key: ISelectionBindingCheck['key'],
): ISelectionBinding[] {
  const {
    serviceName,
    serviceVersion,
    systemId,
    aggregateName,
    aggregateVersion,
    aggregateId,
  } = key;
  const release = spec.services[serviceName]?.releases[serviceVersion];
  if (!release) return [];
  return declaredSubscriptions(release).flatMap(source =>
    'aggregateName' in source &&
    source.aggregateName === aggregateName &&
    source.aggregateVersion === aggregateVersion
      ? [{ ...source, systemId, aggregateId, serviceName, serviceVersion }]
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
  return validateBinding(props, getAggregateSelectionBindings(spec, key));
}

export function validateServiceSelectionBinding(props: ISelectionBindingCheck) {
  const { spec, key } = props;
  return validateBinding(props, getServiceSelectionBindings(spec, key));
}
