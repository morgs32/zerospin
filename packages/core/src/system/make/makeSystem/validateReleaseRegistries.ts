import { isEqual, mapValues } from 'es-toolkit';

import { checkDistinctAuthoredNames } from '../../../declaration/AuthoredNameSchema.ts';
import type { IPublisher } from '../../../declaration/subscriptions.ts';
import { visibleModels } from '../../../models/selectionModels.ts';
import type { ISystem } from '../../types.ts';

// Branches inherit physical rows. A rebuild is required before a table
// changes between an owned model and a selection, or between source Actors.
function subscriptionBindings(
  subscriptions: Readonly<Record<string, { actor: IPublisher }>>,
) {
  return mapValues(subscriptions, ({ actor }) =>
    Object.keys(actor.exposedModels).sort(),
  );
}

/** Validate owner registry keys against the authored release identities. */
export function validateReleaseRegistries(system: ISystem): void {
  const names = checkDistinctAuthoredNames(system);
  if (names !== true) throw new Error(names);
  mapValues(system.services, (serviceRegistry, serviceName) => {
    const serviceVersions = Object.values(serviceRegistry.releases).map(
      release => release.version,
    );
    const firstServiceVersion =
      serviceVersions.length === 0 ? undefined : Math.min(...serviceVersions);
    mapValues(serviceRegistry.releases, (serviceRelease, serviceVersion) => {
      if (serviceRelease.name !== serviceName) {
        throw new Error(
          `Service key ${serviceName} does not match ${serviceRelease.name}`,
        );
      }
      if (String(serviceRelease.version) !== String(serviceVersion)) {
        throw new Error(
          `Service version key ${serviceVersion} does not match ${serviceName} version ${serviceRelease.version}`,
        );
      }
      const { branchFrom, rebuildFrom } = serviceRelease;
      if (branchFrom !== undefined && rebuildFrom !== undefined) {
        throw new Error(
          `Service ${serviceName}@${serviceVersion} can only name one predecessor`,
        );
      }
      const predecessor = branchFrom ?? rebuildFrom;
      if (
        predecessor === undefined &&
        serviceRelease.version !== firstServiceVersion
      ) {
        throw new Error(
          `Service ${serviceName}@${serviceVersion} must name a predecessor`,
        );
      }
      if (
        predecessor !== undefined &&
        (predecessor.version >= serviceRelease.version ||
          predecessor.name !== serviceName ||
          serviceRegistry.releases[predecessor.version] !== predecessor)
      ) {
        throw new Error(
          `Service ${serviceName}@${serviceVersion} must name a registered earlier release of the same Service as its predecessor`,
        );
      }
      const branchRelease =
        branchFrom && serviceRegistry.releases[branchFrom.version];
      if (
        branchRelease &&
        !isEqual(
          subscriptionBindings(serviceRelease.subscriptions),
          subscriptionBindings(branchRelease.subscriptions),
        )
      ) {
        throw new Error(
          `Service ${serviceName}@${serviceVersion} requires rebuildFrom to change subscribed models`,
        );
      }
      if (
        branchRelease !== undefined &&
        !isEqual(
          mapValues(visibleModels(serviceRelease), model => model.version),
          mapValues(visibleModels(branchRelease), model => model.version),
        )
      ) {
        throw new Error(
          `Service ${serviceName}@${serviceVersion} must bind the same model names and versions as its branchFrom predecessor`,
        );
      }
    });
  });
  mapValues(system.aggregates, (aggregateRegistry, aggregateName) => {
    const firstVersion = Math.min(
      ...Object.values(aggregateRegistry.releases).map(
        release => release.version,
      ),
    );
    mapValues(
      aggregateRegistry.releases,
      (aggregateRelease, aggregateVersion) => {
        if (aggregateRelease.name !== aggregateName) {
          throw new Error(
            `Aggregate key ${aggregateName} does not match ${aggregateRelease.name}`,
          );
        }
        if (String(aggregateRelease.version) !== String(aggregateVersion)) {
          throw new Error(
            `Aggregate version key ${aggregateVersion} does not match ${aggregateName} version ${aggregateRelease.version}`,
          );
        }
        const { branchFrom, rebuildFrom } = aggregateRelease;
        if (branchFrom !== undefined && rebuildFrom !== undefined) {
          throw new Error(
            `Aggregate ${aggregateName}@${aggregateVersion} can only name one predecessor`,
          );
        }
        const predecessor = branchFrom ?? rebuildFrom;
        if (
          predecessor === undefined &&
          aggregateRelease.version !== firstVersion
        ) {
          throw new Error(
            `Aggregate ${aggregateName}@${aggregateVersion} must name a predecessor`,
          );
        }
        if (
          predecessor !== undefined &&
          (predecessor.version >= aggregateRelease.version ||
            predecessor.name !== aggregateName ||
            aggregateRegistry.releases[predecessor.version] !== predecessor)
        ) {
          throw new Error(
            `Aggregate ${aggregateName}@${aggregateVersion} must name a registered earlier release of the same Aggregate as its predecessor`,
          );
        }
        const branchRelease =
          branchFrom && aggregateRegistry.releases[branchFrom.version];
        if (
          branchRelease &&
          !isEqual(
            subscriptionBindings(aggregateRelease.subscriptions),
            subscriptionBindings(branchRelease.subscriptions),
          )
        ) {
          throw new Error(
            `Aggregate ${aggregateName}@${aggregateVersion} requires rebuildFrom to change subscribed models`,
          );
        }
        if (
          branchRelease !== undefined &&
          !isEqual(
            mapValues(visibleModels(aggregateRelease), model => model.version),
            mapValues(visibleModels(branchRelease), model => model.version),
          )
        ) {
          throw new Error(
            `Aggregate ${aggregateName}@${aggregateVersion} must bind the same model names and versions as its branchFrom predecessor`,
          );
        }
      },
    );
  });
}
