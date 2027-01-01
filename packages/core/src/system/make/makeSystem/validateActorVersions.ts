import { mapValues } from 'es-toolkit';

import { checkScheduleDispatchers } from '../../checkScheduleDispatchers.ts';
import type { ISystem } from '../../types.ts';

/** Validate actor registration names and historical object identity. */
export function validateActorVersions(system: ISystem): void {
  for (const owner of [
    ...Object.values(system.aggregates),
    ...Object.values(system.services),
  ]) {
    const error = checkScheduleDispatchers(
      owner.scheduleDispatchers,
      Object.values(owner.releases).flatMap(release =>
        Object.keys(release.actors)
          .filter(
            name =>
              Object.keys(release.actors[name]?.scheduledContracts ?? {})
                .length,
          )
          .map(name => ({ name, version: release.version })),
      ),
    );
    if (error) throw new Error(error);
  }
  mapValues(system.aggregates, (aggregateRegistry, aggregateName) => {
    const actors = new Map<string, object>();
    mapValues(aggregateRegistry.releases, aggregateRelease => {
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
