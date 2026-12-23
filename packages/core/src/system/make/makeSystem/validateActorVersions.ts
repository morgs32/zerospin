import { mapValues } from 'es-toolkit';

import type { ISystem } from '../../types.ts';

/** Validate actor registration names and historical object identity. */
export function validateActorVersions(system: ISystem): void {
  mapValues(system.aggregates, (aggregateRegistry, aggregateName) => {
    const actors = new Map<string, object>();
    const protectedActors = new Set<string>();
    for (const release of Object.values(aggregateRegistry.releases)) {
      for (const actor of Object.values(release.actors)) {
        if (actor.sessionAccess) protectedActors.add(actor.name);
      }
    }
    mapValues(aggregateRegistry.releases, aggregateRelease => {
      for (const name of protectedActors) {
        if (!aggregateRelease.actors[name]?.sessionAccess) {
          throw new Error(
            `Aggregate ${aggregateName} must declare sessionAccess for ${name} in every registered release`,
          );
        }
      }
      mapValues(aggregateRelease.actors, (actor, actorName) => {
        if (actor.name !== actorName) {
          throw new Error(
            `Aggregate ${aggregateName} actor key ${actorName} does not match ${actor.name}`,
          );
        }
        const identity = `${actorName}@${actor.version}`;
        const prior = actors.get(identity);
        if (prior !== undefined && prior !== actor) {
          throw new Error(
            `Conflicting aggregate actor ${aggregateName}.${identity}`,
          );
        }
        actors.set(identity, actor);
      });
    });
  });
  mapValues(system.services, (serviceRegistry, serviceName) => {
    const actors = new Map<string, object>();
    mapValues(serviceRegistry.releases, serviceRelease => {
      mapValues(serviceRelease.actors, (actor, actorName) => {
        if (actor.name !== actorName) {
          throw new Error(
            `Service ${serviceName} actor key ${actorName} does not match ${actor.name}`,
          );
        }
        const identity = `${actorName}@${actor.version}`;
        const prior = actors.get(identity);
        if (prior !== undefined && prior !== actor) {
          throw new Error(
            `Conflicting service actor ${serviceName}.${identity}`,
          );
        }
        actors.set(identity, actor);
      });
    });
  });
}
