import type { IDb } from '@zerospin/core/drizzle/types';
import {
  getReleaseDependencies,
  type IReleaseDependency,
} from '@zerospin/core/system/getReleaseDependencies';
import {
  ownerReleaseKey,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual, mapValues, uniqWith } from 'es-toolkit';

import { pendingHostedAttemptPrefix } from '../hostedPlacement.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { isReleaseRetired } from './retiredRelease.js';

export type IExecutableReleaseDependency = IReleaseDependency & {
  readonly status: 'dependency';
  readonly source: IOwnerRelease;
};

/** Accepted releases remain executable across catalog selections until their own retirement. */
function* executableReleaseDependencies(
  specs: readonly ISystemSpec[],
  kv: SyncKvStorage,
): Generator<IExecutableReleaseDependency> {
  for (const spec of specs) {
    const sources: IOwnerRelease[] = [];
    mapValues(spec.aggregates, (owner, aggregateName) =>
      mapValues(owner.releases, ({ version }) =>
        sources.push({ aggregateName, aggregateVersion: version }),
      ),
    );
    mapValues(spec.services, (owner, serviceName) =>
      mapValues(owner.releases, ({ version }) =>
        sources.push({ serviceName, serviceVersion: version }),
      ),
    );
    // An unchanged source release can gain subscribers in a later catalog.
    // Deduplicate the resulting blockers only after visiting every snapshot.
    for (const source of sources) {
      const key = ownerReleaseKey(source);
      if (isReleaseRetired(kv, source)) continue;
      for (const dependency of getReleaseDependencies(spec, source)) {
        // Same-release work is covered by its Chain and active read registrations.
        if (ownerReleaseKey(dependency.release) !== key) {
          yield { status: 'dependency', source, ...dependency };
        }
      }
    }
  }
}

/** Read the immutable declarations and retirement markers inside the final retirement transaction. */
export const readExecutableReleaseDependencies = Effect.fn(
  'SystemRepo.readExecutableReleaseDependencies',
)(function* (
  db: Pick<IDb<typeof systemRepoDbConfig>, 'select'>,
  kv: SyncKvStorage,
  release: IOwnerRelease,
) {
  const { retained } = yield* readAcceptedSystemSpecs(db);
  // Keep each accepted attempt's dependencies executable until its decision.
  const specs = [...retained];
  for (const [, attempt] of kv.list<{ spec: ISystemSpec }>({
    prefix: pendingHostedAttemptPrefix,
  })) {
    specs.push(attempt.spec);
  }
  const blockers: IExecutableReleaseDependency[] = [];
  for (const dependency of executableReleaseDependencies(specs, kv)) {
    if (isEqual(dependency.release, release)) blockers.push(dependency);
  }
  return uniqWith(blockers, isEqual);
});

function describeRelease(release: IOwnerRelease) {
  return 'aggregateName' in release
    ? `Aggregate ${release.aggregateName}@${release.aggregateVersion}`
    : `Service ${release.serviceName}@${release.serviceVersion}`;
}

/** Historical declarations on a retired caller can remain in a newly accepted snapshot. */
export const checkExecutableReleaseDependencies = Effect.fn(
  'SystemRepo.checkExecutableReleaseDependencies',
)(function* (spec: ISystemSpec, kv: SyncKvStorage) {
  for (const dependency of executableReleaseDependencies([spec], kv)) {
    if (isReleaseRetired(kv, dependency.release)) {
      const caller = dependency.caller ? `.${dependency.caller}` : '';
      const member =
        dependency.binding === 'read'
          ? dependency.method
          : `${dependency.contractName}@${dependency.contractVersion}`;
      return yield* makeZerospinError({
        code: 'owner-release-retired',
        message: `${describeRelease(dependency.source)}${caller} requires retired ${describeRelease(dependency.release)}.${member} (${dependency.binding}).`,
        extra: dependency,
      });
    }
  }
});
