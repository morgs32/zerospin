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

import { getHostedReleases } from '../../hostedBundleManifest.js';
import { pendingHostedAttemptPrefix } from '../hostedPlacement.js';

import { isReleaseClosed, isReleaseRetired } from './retiredRelease.js';
import { readReleaseRetirement } from './retireRelease.js';

export type IExecutableReleaseDependency = IReleaseDependency & {
  readonly status: 'dependency';
  readonly source: IOwnerRelease;
};

function* releaseDependencies(
  spec: ISystemSpec,
  sources: readonly IOwnerRelease[],
): Generator<IExecutableReleaseDependency> {
  for (const source of sources) {
    const sourceKey = ownerReleaseKey(source);
    for (const dependency of getReleaseDependencies(spec, source)) {
      // Same-release work is covered by Chain and pinned-read registrations.
      if (ownerReleaseKey(dependency.release) !== sourceKey) {
        yield { status: 'dependency', source, ...dependency };
      }
    }
  }
}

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

export function isDeclaredRetired(spec: ISystemSpec, release: IOwnerRelease) {
  const declared =
    'aggregateName' in release
      ? spec.aggregates[release.aggregateName]?.releases[
          release.aggregateVersion
        ]
      : spec.services[release.serviceName]?.releases[release.serviceVersion];
  return declared?.retired === true;
}

/** Connect marked members by exact dependencies in either direction. */
function connectedRetirements(
  marked: ReadonlyMap<string, IOwnerRelease>,
  edges: readonly IExecutableReleaseDependency[],
) {
  const adjacent = new Map<string, string[]>();
  const connect = (from: string, to: string) => {
    const neighbors = adjacent.get(from);
    if (neighbors) neighbors.push(to);
    else adjacent.set(from, [to]);
  };
  for (const { source, release } of edges) {
    const from = ownerReleaseKey(source);
    const to = ownerReleaseKey(release);
    if (!marked.has(from) || !marked.has(to)) continue;
    connect(from, to);
    connect(to, from);
  }

  const remaining = new Set(marked.keys());
  const groups: IOwnerRelease[][] = [];
  for (const key of remaining) {
    const queue = [key];
    const group: IOwnerRelease[] = [];
    remaining.delete(key);
    for (const member of queue) {
      group.push(marked.get(member)!);
      for (const neighbor of adjacent.get(member) ?? []) {
        if (remaining.delete(neighbor)) queue.push(neighbor);
      }
    }
    groups.push(group);
  }
  return groups;
}

/** These refusals originate in the exact executable dependency graph. */
export class ExecutableReleaseDependencyError extends ZerospinError<
  'owner-release-retired' | 'system-spec-invalid'
> {}

const planReleaseRetirements = Effect.fn('SystemRepo.planReleaseRetirements')(
  function* (props: {
    spec: ISystemSpec;
    retained: readonly ISystemSpec[];
    kv: SyncKvStorage;
  }) {
    const { spec, retained, kv } = props;
    const marked = new Map<string, IOwnerRelease>();
    for (const release of getHostedReleases(spec)) {
      if (isDeclaredRetired(spec, release)) {
        if (!isReleaseRetired(kv, release)) {
          marked.set(ownerReleaseKey(release), release);
        }
      } else if (isReleaseClosed(kv, release)) {
        return yield* new ExecutableReleaseDependencyError({
          code: 'owner-release-retired',
          message: `Cannot reactivate retired ${describeRelease(release)}.`,
        });
      }
    }
    if (marked.size === 0) return [];

    const edges: IExecutableReleaseDependency[] = [];
    for (const snapshot of [spec, ...retained, ...pendingReleaseSpecs(kv)]) {
      // Include candidate history-only releases to derive the group even on
      // a cold installation where neither release has executed.
      const sources = getHostedReleases(snapshot).filter(
        source =>
          !isReleaseRetired(kv, source) &&
          (snapshot === spec || !isDeclaredRetired(snapshot, source)),
      );
      edges.push(...releaseDependencies(snapshot, sources));
    }
    const groups = connectedRetirements(marked, edges);
    for (const group of groups) {
      const status = readReleaseRetirement(kv, group);
      if (status.status !== 'blocked' || status.blockers.length === 0) continue;
      return yield* new ExecutableReleaseDependencyError({
        code: 'system-spec-invalid',
        message: 'The marked releases overlap an existing retirement group.',
        extra: { releases: status.releases, blockers: status.blockers },
      });
    }
    const blockers = uniqWith(
      edges.filter(
        ({ source, release }) =>
          marked.has(ownerReleaseKey(release)) &&
          !marked.has(ownerReleaseKey(source)),
      ),
      isEqual,
    );
    if (blockers.length > 0) {
      const details = blockers.map(
        ({ source, binding, release }) =>
          `${describeRelease(source)} requires ${describeRelease(release)} (${binding})`,
      );
      return yield* new ExecutableReleaseDependencyError({
        code: 'system-spec-invalid',
        message: `Cannot retire marked releases: ${[...new Set(details)].join('; ')}.`,
        extra: { blockers },
      });
    }

    return groups;
  },
);

/** Recheck the graph at inspection, catalog acceptance and activation. */
export const checkExecutableReleaseDependencies = Effect.fn(
  'SystemRepo.checkExecutableReleaseDependencies',
)(function* (props: {
  spec: ISystemSpec;
  retained: readonly ISystemSpec[];
  kv: SyncKvStorage;
}) {
  const { spec, kv } = props;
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
    if (
      isReleaseClosed(kv, dispatcher) ||
      isDeclaredRetired(spec, dispatcher)
    ) {
      return yield* new ExecutableReleaseDependencyError({
        code: 'owner-release-retired',
        message: `Cannot designate retired ${describeRelease(dispatcher)} as schedule dispatcher.`,
      });
    }
  }

  const active = getHostedReleases(spec).filter(
    release => !isDeclaredRetired(spec, release),
  );
  for (const dependency of releaseDependencies(spec, active)) {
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
  return yield* planReleaseRetirements(props);
});
