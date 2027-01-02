import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { initializeRetirementSpec } from './initializeRetirementSpec.ts';

export { initializeRetirementSpec } from './initializeRetirementSpec.ts';

export function makeRetirementSpec(
  base: ISystemSpec,
  releases: readonly IOwnerRelease[],
) {
  const aggregates = { ...base.aggregates };
  const services = { ...base.services };
  for (const release of releases) {
    if ('aggregateName' in release) {
      const { aggregateName, aggregateVersion } = release;
      const aggregate = aggregates[aggregateName];
      const declaration = aggregate?.releases[aggregateVersion];
      if (!declaration) {
        throw new Error(
          `Missing Aggregate ${aggregateName}@${aggregateVersion}`,
        );
      }
      aggregates[aggregateName] = {
        ...aggregate,
        releases: {
          ...aggregate.releases,
          [aggregateVersion]: { ...declaration, retired: true },
        },
      };
    } else {
      const { serviceName, serviceVersion } = release;
      const service = services[serviceName];
      const declaration = service?.releases[serviceVersion];
      if (!declaration) {
        throw new Error(`Missing Service ${serviceName}@${serviceVersion}`);
      }
      services[serviceName] = {
        ...service,
        releases: {
          ...service.releases,
          [serviceVersion]: { ...declaration, retired: true },
        },
      };
    }
  }
  const body = { ...base, aggregates, services };
  return { ...body, hash: hashSystemSpec(body) };
}

export async function activateReleaseRetirements(
  releases: readonly IOwnerRelease[],
  editSpec?: (spec: ISystemSpec) => ISystemSpec,
) {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const current = await Effect.runPromise(
    readRpcEnvelope(await catalog.getAcceptedSystemSpec()),
  );
  if (!current) throw new Error('No current test SystemSpec');
  const base = editSpec ? editSpec(current) : current;
  const marked = makeRetirementSpec(base, releases);
  const registration = await catalog.registerSystemSpec({ spec: marked });
  if (registration.result._tag === 'Failure') return registration.result;
  if (exports.SystemRepo) {
    await runInDurableObject(
      exports.SystemRepo.getByName('system'),
      (instance, { storage }) =>
        initializeRetirementSpec(instance, storage, marked),
    );
  } else {
    // Cloudflare's test callbacks only run on Durable Objects in their own
    // isolate. Owner Worker fixtures use a test-only RPC on the System Worker.
    const fixture = catalog as typeof catalog & {
      initializeRetirementSpecForTest(spec: ISystemSpec): Promise<void>;
    };
    await fixture.initializeRetirementSpecForTest(marked);
  }
  return registration.result;
}
