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
import { ZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual, mapValues, uniqWith } from 'es-toolkit';

import { pendingHostedAttemptPrefix } from '../hostedPlacement.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { isReleaseClosed, isReleaseRetired } from './retiredRelease.js';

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
  const specs = [...retained, ...pendingReleaseSpecs(kv)];
  const blockers: IExecutableReleaseDependency[] = [];
  for (const dependency of executableReleaseDependencies(specs, kv)) {
    if (isEqual(dependency.release, release)) blockers.push(dependency);
  }
  return uniqWith(blockers, isEqual);
});

function* pendingReleaseSpecs(kv: SyncKvStorage): Generator<ISystemSpec> {
  for (const [, attempt] of kv.list<{ spec: ISystemSpec }>({
    prefix: pendingHostedAttemptPrefix,
  })) {
    yield attempt.spec;
  }
}

function describeRelease(release: IOwnerRelease) {
  return 'aggregateName' in release
    ? `Aggregate ${release.aggregateName}@${release.aggregateVersion}`
    : `Service ${release.serviceName}@${release.serviceVersion}`;
}

/** An authored-only cycle remains valid. A subscription edge needs a return path to close a cycle. */
function findSubscriptionCycle(edges: readonly IExecutableReleaseDependency[]) {
  const outgoing = new Map<string, IExecutableReleaseDependency[]>();
  for (const edge of edges) {
    const key = ownerReleaseKey(edge.source);
    const adjacent = outgoing.get(key);
    if (adjacent) adjacent.push(edge);
    else outgoing.set(key, [edge]);
  }
  for (const subscription of edges) {
    if (subscription.binding !== 'subscription') continue;
    const consumer = ownerReleaseKey(subscription.source);
    const publisher = ownerReleaseKey(subscription.release);
    const queue = [publisher];
    const previous = new Map<string, IExecutableReleaseDependency | null>([
      [publisher, null],
    ]);
    for (const source of queue) {
      for (const edge of outgoing.get(source) ?? []) {
        const release = ownerReleaseKey(edge.release);
        if (previous.has(release)) continue;
        previous.set(release, edge);
        if (release === consumer) {
          const path = [edge];
          let step = previous.get(source);
          while (step) {
            path.push(step);
            step = previous.get(ownerReleaseKey(step.source));
          }
          return [subscription, ...path.reverse()];
        }
        queue.push(release);
      }
    }
  }
  return undefined;
}

/** These deployment refusals originate in the exact executable dependency graph. */
export class ExecutableReleaseDependencyError extends ZerospinError<
  'owner-release-retired' | 'system-spec-invalid'
> {}

/** Recheck the graph at inspection and at catalog acceptance using exact executable releases. */
export const checkExecutableReleaseDependencies = Effect.fn(
  'SystemRepo.checkExecutableReleaseDependencies',
)(function* (props: {
  spec: ISystemSpec;
  retained: readonly ISystemSpec[];
  kv: SyncKvStorage;
}) {
  const { spec, retained, kv } = props;
  const dispatchers: IOwnerRelease[] = [];
  mapValues(spec.aggregates, ({ scheduleDispatcher }, aggregateName) => {
    if (scheduleDispatcher !== undefined) {
      dispatchers.push({ aggregateName, aggregateVersion: scheduleDispatcher });
    }
  });
  mapValues(spec.services, ({ scheduleDispatcher }, serviceName) => {
    if (scheduleDispatcher !== undefined) {
      dispatchers.push({ serviceName, serviceVersion: scheduleDispatcher });
    }
  });
  for (const dispatcher of dispatchers) {
    if (isReleaseClosed(kv, dispatcher)) {
      return yield* new ExecutableReleaseDependencyError({
        code: 'owner-release-retired',
        message: `Cannot designate retired ${describeRelease(dispatcher)} as schedule dispatcher.`,
      });
    }
  }

  const incoming = [...executableReleaseDependencies([spec], kv)];
  for (const dependency of incoming) {
    if (!isReleaseClosed(kv, dependency.release)) continue;
    const caller = dependency.caller ? `.${dependency.caller}` : '';
    const member =
      dependency.binding === 'subscription'
        ? ''
        : dependency.binding === 'read'
          ? `.${dependency.method}`
          : `.${dependency.contractName}@${dependency.contractVersion}`;
    return yield* new ExecutableReleaseDependencyError({
      code: 'owner-release-retired',
      message: `${describeRelease(dependency.source)}${caller} requires retired ${describeRelease(dependency.release)}${member} (${dependency.binding}).`,
      extra: dependency,
    });
  }
  const others = [...retained, ...pendingReleaseSpecs(kv)];
  const edges = [...incoming, ...executableReleaseDependencies(others, kv)];
  const cycle = findSubscriptionCycle(edges);
  if (cycle) {
    const path = cycle.map(
      ({ source, binding }) => `${describeRelease(source)} -[${binding}]->`,
    );
    const closing = cycle.at(-1)!;
    return yield* new ExecutableReleaseDependencyError({
      code: 'system-spec-invalid',
      message: `Executable release dependency cycle: ${path.join(' ')} ${describeRelease(closing.release)}.`,
      extra: { cycle },
    });
  }
});
