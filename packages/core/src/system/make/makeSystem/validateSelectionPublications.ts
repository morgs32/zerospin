import { mapValues } from 'es-toolkit';

import { getAggregateSelectionImport } from '../../../models/importAggregateSelection.ts';
import type { IAnyServiceRelease } from '../../../service/types.ts';
import type { ISystem } from '../../types.ts';

/** A publication and its import must agree on both releases and the exact limited model. */
export function validateSelectionPublications(system: ISystem) {
  const paired = new Map<IAnyServiceRelease, Set<string>>();
  mapValues(system.aggregates, registry =>
    mapValues(registry.releases, aggregate =>
      mapValues(aggregate.actors, actor => {
        const publication = actor.publishTo;
        if (!publication) return;
        const { service, version, exposedModels } = publication;
        const destination = Object.hasOwn(system.services, service.name)
          ? system.services[service.name]?.releases[version]
          : undefined;
        if (destination?.definition !== service) {
          throw new Error(
            `Actor ${aggregate.name}.${actor.name} requires the exact registered Service ${service.name}@${version}`,
          );
        }
        const matched = paired.get(destination) ?? new Set<string>();
        mapValues(exposedModels, (model, name) => {
          const imported = destination.models[name];
          const source = imported && getAggregateSelectionImport(imported);
          if (
            source?.aggregate !== aggregate.definition ||
            source.aggregateVersion !== aggregate.version ||
            source.actorName !== actor.name ||
            source.actorVersion !== actor.version ||
            source.model !== model
          ) {
            throw new Error(
              `Service ${service.name}@${version} must import the exact ${aggregate.name}@${aggregate.version}.${actor.name}@${actor.version} selection for ${name}`,
            );
          }
          matched.add(name);
        });
        paired.set(destination, matched);
      }),
    ),
  );
  mapValues(system.services, registry =>
    mapValues(registry.releases, service => {
      const predecessor = service.branchFrom ?? service.rebuildFrom;
      const previous = predecessor && registry.releases[predecessor.version];
      mapValues(service.models, (model, name) => {
        // An unchanged import replays the same recorded commands on later releases.
        if (
          getAggregateSelectionImport(model) &&
          !paired.get(service)?.has(name) &&
          previous?.models[name] !== model
        ) {
          throw new Error(
            `Service ${service.name}@${service.version} import ${name} requires a matching Aggregate publication`,
          );
        }
      });
    }),
  );
}
