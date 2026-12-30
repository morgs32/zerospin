import { mapValues } from 'es-toolkit';

import {
  checkSubscriptionPublishers,
  isSubscriptionActor,
} from '../../../actor/isSubscriptionActor.ts';
import type { IAnyAggregateRelease } from '../../../aggregate/types.ts';
import {
  aggregateDeclarations,
  serviceDeclarations,
  type IPublisher,
} from '../../../declaration/subscriptions.ts';
import { isSubscribed } from '../../../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { ISystem } from '../../types.ts';

// Compare each source declaration with the Actors on one registered release.
// validateSubscriptions checks object identity at runtime.
type IRegisteredSubscription<
  REGISTRY,
  FIELD extends 'aggregate' | 'service',
> = {
  [N in keyof REGISTRY]: REGISTRY[N] extends { releases: infer RELEASES }
    ? {
        [V in keyof RELEASES]: RELEASES[V] extends { actors: infer ACTORS }
          ? Record<FIELD, { name: N }> & {
              version: V;
              actor: Extract<ACTORS[keyof ACTORS], IPublisher>;
            }
          : never;
      }[keyof RELEASES]
    : never;
}[keyof REGISTRY];

export type ICheckedSubscriptions<
  RELEASE,
  REGISTRY,
  FIELD extends 'aggregate' | 'service',
> = RELEASE extends { readonly __subscriptionSources?: infer SOURCES }
  ? string extends keyof SOURCES
    ? unknown
    : {
        readonly __subscriptionSources?: {
          [N in keyof SOURCES]: IRegisteredSubscription<REGISTRY, FIELD>;
        };
      }
  : unknown;

function validatePublishers(
  release: IAnyAggregateRelease | IAnyServiceRelease,
) {
  const checked = checkSubscriptionPublishers(
    Object.values(release.actors),
    name => isSubscribed(release.models, name),
  );
  if (checked !== true) throw new Error(checked);
}

export function validateSubscriptions(system: ISystem) {
  mapValues(system.services, registry =>
    mapValues(registry.releases, consumer => {
      validatePublishers(consumer);
      mapValues(
        serviceDeclarations.get(consumer)?.sources ?? {},
        ({ aggregate, version, actor }, name) => {
          const release = system.aggregates[aggregate.name]?.releases[version];
          if (release?.definition !== aggregate) {
            throw new Error(
              `Service subscription ${name} requires the exact registered Aggregate ${aggregate.name}@${version}`,
            );
          }
          if (
            release.actors[actor.name] !== actor ||
            !isSubscriptionActor(actor)
          ) {
            throw new Error(
              `Service subscription ${name} requires the exact Actor ${aggregate.name}@${version}.${actor.name}@${actor.version}`,
            );
          }
        },
      );
    }),
  );
  mapValues(system.aggregates, registry =>
    mapValues(registry.releases, consumer => {
      validatePublishers(consumer);
      mapValues(
        aggregateDeclarations.get(consumer)?.sources ?? {},
        ({ service, version, actor }, name) => {
          const release = system.services[service.name]?.releases[version];
          if (release?.definition !== service) {
            throw new Error(
              `Aggregate subscription ${name} requires the exact registered Service ${service.name}@${version}`,
            );
          }
          if (
            release.actors[actor.name] !== actor ||
            !isSubscriptionActor(actor)
          ) {
            throw new Error(
              `Aggregate subscription ${name} requires the exact Actor ${service.name}@${version}.${actor.name}@${actor.version}`,
            );
          }
        },
      );
    }),
  );
}
