import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystemSpec } from '@zerospin/core/system/types';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { hostedPlacement } from './SystemRepo/hostedAgentWakeGate.js';
import type { IHostedReleaseScope } from './SystemRepo/hostedCatalog.js';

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

export function validateHostedBundleManifest(
  input: unknown,
  releases: readonly IHostedReleaseScope['release'][],
) {
  const spec = Schema.decodeUnknownSync(SystemSpecSchema)(input, {
    onExcessProperty: 'error',
  });
  if (hashSystemSpec(spec) !== spec.hash) {
    throw new Error(
      'Submitted SystemSpec hash does not match the declaration.',
    );
  }
  const expected = getHostedReleases(spec);
  const byPlacement = new Map(
    releases.map(release => [hostedPlacement(release), release]),
  );
  if (
    byPlacement.size !== releases.length ||
    expected.length !== releases.length ||
    expected.some(
      release => !isEqual(release, byPlacement.get(hostedPlacement(release))),
    )
  ) {
    throw new Error(
      'Submitted Workers do not match the releases declared by the SystemSpec.',
    );
  }
}
