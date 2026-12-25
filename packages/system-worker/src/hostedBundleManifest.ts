import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { isEqual, mapValues } from 'es-toolkit';

import type { IHostedReleaseScope } from './SystemRepo/hostedCatalog.js';
import { hostedPlacement } from './SystemRepo/hostedPlacement.js';

export function getHostedReleases(spec: ISystemSpec) {
  const releases: IHostedReleaseScope['release'][] = [];
  mapValues(spec.aggregates, (owner, aggregateName) =>
    mapValues(owner.releases, ({ version }) =>
      releases.push({ aggregateName, aggregateVersion: version }),
    ),
  );
  mapValues(spec.services, (owner, serviceName) =>
    mapValues(owner.releases, ({ version }) =>
      releases.push({ serviceName, serviceVersion: version }),
    ),
  );
  mapValues(spec.aggregateAgents, (agents, aggregateName) =>
    mapValues(agents, (selection, agentName) =>
      releases.push({ aggregateName, agentName, ...selection }),
    ),
  );
  mapValues(spec.serviceAgents, (agents, serviceName) =>
    mapValues(agents, (selection, agentName) =>
      releases.push({ serviceName, agentName, ...selection }),
    ),
  );
  return releases;
}

export function validateHostedBundleManifest({
  spec,
  modules,
}: {
  spec: ISystemSpec;
  modules: readonly Pick<IHostedReleaseScope, 'release'>[];
}) {
  if (hashSystemSpec(spec) !== spec.hash) {
    throw new Error(
      'Submitted SystemSpec hash does not match the declaration.',
    );
  }
  if (
    !matchesHostedReleases(
      spec,
      modules.map(module => module.release),
    )
  ) {
    throw new Error(
      'Submitted Workers do not match the releases declared by the SystemSpec.',
    );
  }
}

export function matchesHostedReleases(
  spec: ISystemSpec,
  releases: readonly IHostedReleaseScope['release'][],
) {
  const expected = getHostedReleases(spec);
  const byPlacement = new Map(
    releases.map(release => [hostedPlacement(release), release]),
  );
  return (
    byPlacement.size === releases.length &&
    expected.length === releases.length &&
    expected.every(release =>
      isEqual(release, byPlacement.get(hostedPlacement(release))),
    )
  );
}
