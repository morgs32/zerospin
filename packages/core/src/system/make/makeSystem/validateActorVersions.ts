import { mapValues } from 'es-toolkit';

import { checkScheduleDispatcher } from '../../checkScheduleDispatcher.ts';
import type { ISystem } from '../../types.ts';

/** Validate actor registration names and historical object identity. */
export function validateActorVersions(system: ISystem): void {
  for (const owner of [
    ...Object.values(system.aggregates),
    ...Object.values(system.services),
  ]) {
    const error = checkScheduleDispatcher(
      owner.scheduleDispatcher,
      Object.values(owner.releases)
        .filter(
          release =>
            !owner.retiredReleases?.includes(release.version) ||
            release.version === owner.scheduleDispatcher,
        )
        .filter(
          release =>
            Object.keys(release.scheduledContracts ?? {}).length > 0 ||
            Object.keys(release.actors).some(
              name =>
                Object.keys(release.actors[name]?.scheduledContracts ?? {})
                  .length > 0,
            ),
        )
        .map(release => release.version),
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
