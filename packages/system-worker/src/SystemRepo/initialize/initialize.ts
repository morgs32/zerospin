import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { getAggregateSelectionConsumers } from '@zerospin/core/system/selectionSubscriptions';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  isZerospinError,
  makeZerospinError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeFn, type IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { isEqual, mapValues } from 'es-toolkit';

import { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IHostedDeploymentAttempt } from '../../hostedDeploymentAttempt.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { getAggregateIds } from '../getAggregateIds/getAggregateIds.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { requireCurrentSystemSpec } from '../requireAcceptedSystemSpec.js';
import {
  checkExecutableReleaseDependencies,
  isDeclaredRetired,
} from '../retireRelease/readExecutableReleaseDependencies.js';
import { isReleaseClosed } from '../retireRelease/retiredRelease.js';
import { retireReleases } from '../retireRelease/retireRelease.js';
import { authorizeSelectionEnrollment } from '../retireRelease/selectionRetirement.js';
import {
  clearOwnerStartupCheckpoints,
  ownerInitializationId,
  ownerStartupCheckpointPrefix,
  recordSelectionReadiness,
  selectionReadinessKey,
} from '../selectionReadiness.js';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
  type systemRepoDbConfig,
} from '../systemRepoDbConfig.js';

import {
  activateScheduling,
  readSchedulerActivation,
  SCHEDULER_ACTIVATION_KEY,
} from './activateScheduling.js';
import { initializeInstanceSelections } from './initializeSelections.js';

const readInitializationSpec = Effect.fn('SystemRepo.readInitializationSpec')(
  function* (db: IDb<typeof systemRepoDbConfig>) {
    if (!env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) return yield* getSystemSpec();
    const spec = yield* getAcceptedSystemSpec({ db, selection: undefined });
    if (!spec) return yield* makeZerospinError('system-spec-not-accepted');
    return spec;
  },
);

function requireOwnerAttempt(kv: SyncKvStorage, pending: IOwnerInitialization) {
  return Effect.suspend(() =>
    isEqual(kv.get(PENDING_OWNER_INITIALIZATION), pending)
      ? Effect.void
      : Effect.fail(makeZerospinError('system-spec-not-accepted')),
  );
}

// The activation gate rejects before RPC dispatch. A disconnect or any
// unclassified startup error leaves the exact same hosted attempt resumable.
const awaitOwnerStartup = Effect.fn('SystemRepo.awaitOwnerStartup')(
  function* (props: {
    repo: { awaitStartup(): Promise<IRpcEnvelope<void, never>> };
    release: string;
  }) {
    const { repo, release } = props;
    yield* Effect.promise(() => repo.awaitStartup()).pipe(
      Effect.catchDefect(error =>
        env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY &&
        error instanceof Error &&
        error.message === 'hosted-owner-adapter-refused'
          ? Effect.fail(
              makeZerospinError({
                code: 'hosted-owner-adapter-refused',
                message: `Cannot initialize ${release}. Historical command adaptation failed.`,
              }),
            )
          : Effect.die(error),
      ),
      Effect.flatMap(readRpcEnvelope),
    );
  },
);

/** A dormant Aggregate needs to deliver its initial selection without another command. */
const initializeAggregateReleases = Effect.fn(
  'SystemRepo.initializeAggregateReleases',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  systemId: string;
  system: ISystemSpec;
  hosted: IOwnerInitialization['hosted'];
  kv: SyncKvStorage;
  pending: IOwnerInitialization;
  scheduledOnly: boolean;
}) {
  const { db, systemId, system, hosted, kv, pending, scheduledOnly } = props;
  const initializationId = ownerInitializationId(pending);
  const checkpointPrefix = ownerStartupCheckpointPrefix(pending);

  const initialized = new Map<string, IOwnerRelease>();
  yield* Effect.all(
    mapValues(system.aggregates, (aggregate, aggregateName) =>
      Effect.gen(function* () {
        // Hosted readiness covers every release. A local or self-hosted deployment
        // opens releases participating in subscriptions or Actor dispatch.
        const isAggregateEligible = (aggregateVersion: number) =>
          !isReleaseClosed(kv, { aggregateName, aggregateVersion }) &&
          !isDeclaredRetired(system, { aggregateName, aggregateVersion });
        const isServiceEligible = (
          serviceName: string,
          serviceVersion: number,
        ) =>
          !isReleaseClosed(kv, { serviceName, serviceVersion }) &&
          !isDeclaredRetired(system, { serviceName, serviceVersion });
        const dispatcher = aggregate.scheduleDispatcher;
        const releases = Object.values(aggregate.releases).filter(
          ({ version, subscriptions }) =>
            isAggregateEligible(version) &&
            (dispatcher === version ||
              (!scheduledOnly &&
                (hosted !== undefined ||
                  Object.keys(subscriptions ?? {}).length > 0 ||
                  getAggregateSelectionConsumers(system, {
                    aggregateName,
                    aggregateVersion: version,
                  }).length > 0))),
        );
        if (releases.length === 0) return;
        const ids = yield* getAggregateIds({ db, aggregateName });
        yield* Effect.forEach(
          ids,
          aggregateId =>
            Effect.gen(function* () {
              const key = { systemId, aggregateName, aggregateId };
              const checkpoint =
                checkpointPrefix + JSON.stringify([aggregateName, aggregateId]);
              const completed = kv.get<string[] | null>(checkpoint);
              const retainGrants = (grants: readonly string[]) => {
                for (const { version: aggregateVersion } of releases) {
                  const evaluator = { aggregateName, aggregateVersion };
                  const grant = selectionReadinessKey(evaluator, aggregateId);
                  if (grants.includes(grant)) initialized.set(grant, evaluator);
                }
              };
              if (completed) {
                retainGrants(completed);
                return;
              }
              const commitCheckpoint = (grants: string[] | null) =>
                db.transaction(() => {
                  const current = kv.get<IOwnerInitialization>(
                    PENDING_OWNER_INITIALIZATION,
                  );
                  if (!isEqual(current, pending)) {
                    return Effect.fail(
                      makeZerospinError('system-spec-not-accepted'),
                    );
                  }
                  kv.put(checkpoint, grants);
                  return Effect.void;
                });
              if (completed === undefined) {
                const chain = yield* AggregateChain.getRepo({ key });
                yield* requireOwnerAttempt(kv, pending);
                yield* Effect.promise(() =>
                  chain.enrollAggregateReleases(),
                ).pipe(Effect.flatMap(readRpcEnvelope));
                for (const release of releases) {
                  if (!isAggregateEligible(release.version)) continue;
                  const repo = yield* getAggregateVersionRepo({
                    key: { ...key, aggregateVersion: release.version },
                  });
                  yield* requireOwnerAttempt(kv, pending);
                  yield* awaitOwnerStartup({
                    repo,
                    release: `Aggregate ${aggregateName}@${release.version}`,
                  });
                }
                // Keep the wake checkpoint even if a selection wait is interrupted.
                yield* commitCheckpoint(null);
              }
              const grants: string[] = [];
              // Both families have left their activation gates. Delivery can
              // call either Chain and execution can call back into this Repo.
              for (const release of releases) {
                if (!isAggregateEligible(release.version)) continue;
                const instance = { ...key, aggregateVersion: release.version };
                yield* initializeInstanceSelections({
                  system,
                  key: instance,
                  initializationId,
                  isAggregateEligible,
                  isServiceEligible,
                  authorize: (binding, subscriber) =>
                    authorizeSelectionEnrollment(db, {
                      kv,
                      binding,
                      subscriber,
                      isCurrent: () =>
                        isEqual(kv.get(PENDING_OWNER_INITIALIZATION), pending),
                    }),
                }).pipe(
                  Effect.catchIf(
                    error =>
                      isZerospinError(error) &&
                      error.code === 'owner-release-retired' &&
                      !isAggregateEligible(release.version),
                    () => Effect.void,
                  ),
                );
                if (
                  isAggregateEligible(release.version) &&
                  Object.keys(release.subscriptions ?? {}).length > 0
                ) {
                  grants.push(selectionReadinessKey(instance, aggregateId));
                }
              }
              // No application grant is written from inside the remote wait.
              yield* commitCheckpoint(grants);
              retainGrants(grants);
            }),
          { concurrency: 8, discard: true },
        );
      }),
    ),
    { concurrency: 1 },
  );
  return initialized;
});

/*
 * SystemRepo establishes Service membership before asking any selected release to
 * finish startup. Hosted Chains may already be running when their release list
 * changes.
 *
 * 1. Select the affected Services.
 * 2. Confirm Chain enrollment.
 * 3. Wait for each required materialization.
 */
const initializeServices = Effect.fn('SystemRepo.initializeServices')(
  function* (
    systemId: string,
    system: ISystemSpec,
    pending: IOwnerInitialization,
    kv: SyncKvStorage,
    db: IDb<typeof systemRepoDbConfig>,
    scheduledOnly: boolean,
  ) {
    const { hosted } = pending;
    const prefix = ownerStartupCheckpointPrefix(pending);
    // 1 — Use the deployment's recorded work when present. An omitted Service can
    // still require an empty membership update.
    const services = scheduledOnly
      ? []
      : (hosted?.owners?.services ??
        Object.values(
          mapValues(system.services, (service, serviceName) => ({
            serviceName,
            startupVersions: Object.values(service.releases)
              .filter(
                release =>
                  !release.retired &&
                  !isReleaseClosed(kv, {
                    serviceName,
                    serviceVersion: release.version,
                  }),
              )
              .map(release => release.version),
          })),
        ).filter(({ startupVersions }) => startupVersions.length > 0));

    const serviceStartups = new Map(
      services.map(service => [
        service.serviceName,
        new Set(service.startupVersions),
      ]),
    );
    mapValues(system.services, (service, serviceName) => {
      const version = service.scheduleDispatcher;
      if (version !== undefined) {
        const versions = serviceStartups.get(serviceName) ?? new Set<number>();
        versions.add(version);
        serviceStartups.set(serviceName, versions);
      }
    });

    // 2 — A self-hosted Chain reads its static declaration at startup. Hosted
    // replies must match the catalog commit and the deploying attempt.
    for (const serviceName of serviceStartups.keys()) {
      const chain = yield* getServiceChain({ key: { systemId, serviceName } });
      yield* requireOwnerAttempt(kv, pending);
      if (!hosted) {
        yield* Effect.promise(() => chain.awaitStartup()).pipe(
          Effect.flatMap(readRpcEnvelope),
        );
        continue;
      }
      const { acceptanceOrder, attemptId, catalogOrder } = hosted;
      const releases = Object.values(
        system.services[serviceName]?.releases ?? {},
      ).map(({ version, branchFrom, rebuildFrom }) => ({
        version,
        ...(branchFrom !== undefined ? { branchFrom } : {}),
        ...(rebuildFrom !== undefined ? { rebuildFrom } : {}),
      }));
      const applied = yield* Effect.promise(() =>
        chain.enrollServiceReleases({
          catalogOrder,
          acceptanceOrder,
          attemptId,
          releases,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (
        applied.catalogOrder !== catalogOrder ||
        applied.acceptanceOrder !== acceptanceOrder ||
        applied.attemptId !== attemptId
      ) {
        return yield* makeZerospinError('service-replay-enrollment-failed');
      }
    }

    // 3 — Each startup captures its own finalized prefix. Later replay cannot
    // extend this wait.
    for (const [serviceName, startupVersions] of serviceStartups) {
      for (const serviceVersion of startupVersions) {
        const release = { serviceName, serviceVersion };
        if (
          isReleaseClosed(kv, release) ||
          isDeclaredRetired(system, release)
        ) {
          continue;
        }
        const checkpoint =
          prefix + JSON.stringify(['service', serviceName, serviceVersion]);
        if (kv.get(checkpoint) === true) continue;
        const repo = yield* getServiceVersionRepo({
          key: { systemId, serviceName, serviceVersion },
        });
        yield* requireOwnerAttempt(kv, pending);
        yield* awaitOwnerStartup({
          repo,
          release: `Service ${serviceName}@${serviceVersion}`,
        });
        // A cold retry must not start another full replay for this release.
        yield* db.transaction(() => {
          const current = kv.get<IOwnerInitialization>(
            PENDING_OWNER_INITIALIZATION,
          );
          if (!isEqual(current, pending)) {
            return Effect.fail(makeZerospinError('system-spec-not-accepted'));
          }
          kv.put(checkpoint, true);
          return Effect.void;
        });
      }
    }
  },
);

/** Publish the shared owner result only for the exact attempt that earned it. */
const completeOwnerStartup = makeTx('SystemRepo.completeOwnerStartup')(
  function* (
    tx: ITx<typeof systemRepoDbConfig>,
    props: {
      kv: SyncKvStorage;
      pending: IOwnerInitialization;
      system: ISystemSpec;
      initialized: ReadonlyMap<string, IOwnerRelease>;
    },
  ) {
    const { kv, pending, system, initialized } = props;
    yield* requireOwnerAttempt(kv, pending);
    yield* requireCurrentSystemSpec(tx, system.hash);
    for (const [key, release] of initialized) {
      if (!isReleaseClosed(kv, release)) kv.put(key, 'ready');
    }
    // Local applications can open after owner readiness. Hosted applications
    // wait for deployment activation.
    if (!pending.hosted) return pending;
    clearOwnerStartupCheckpoints(kv, pending);
    const completed = {
      hash: system.hash,
      hosted: { ...pending.hosted, owners: null },
    };
    kv.put(PENDING_OWNER_INITIALIZATION, completed);
    return completed;
  },
);

/** Key an in-flight owner run without changing the durable checkpoint identity. */
export function ownerStartupAttemptKey(pending: IOwnerInitialization) {
  return JSON.stringify([
    ownerInitializationId(pending),
    pending.hosted?.acceptanceOrder ?? null,
  ]);
}

type IJoinOwnerStartup = (
  pending: IOwnerInitialization,
  startup: Effect.Effect<
    IOwnerInitialization,
    IAnyError | IZerospinErrorJson,
    unknown
  >,
) => Effect.Effect<IOwnerInitialization, IAnyError | IZerospinErrorJson>;

/*
 * SystemRepo resumes initialization for an accepted deployment. A later deployment
 * can replace the pending work while an owner RPC is in flight.
 *
 * 1. Read the current selection.
 * 2. Initialize pending owners.
 * 3. Clear only the covered request.
 */
export const initializeOwners = makeFn('SystemRepo.initializeOwners')(
  function* (props: {
    systemId: string;
    kv: DurableObjectStorage['kv'];
    db: IDb<typeof systemRepoDbConfig>;
    system?: ISystemSpec;
    attempt?: IHostedDeploymentAttempt;
    observed?: IOwnerInitialization;
    joinOwnerStartup: IJoinOwnerStartup;
  }) {
    const {
      systemId,
      db,
      kv,
      attempt,
      joinOwnerStartup,
      observed,
      system: supplied,
    } = props;

    // 1 — Require the same hash and, for a hosted attempt, the matching acceptance
    // order before starting its work.
    const system = supplied ?? (yield* readInitializationSpec(db));
    yield* requireCurrentSystemSpec(db, system.hash);
    let pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
    if (
      observed &&
      (!pending ||
        ownerStartupAttemptKey(observed) !== ownerStartupAttemptKey(pending))
    ) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    if (pending) {
      const ownerAttempt = pending;
      const { hosted } = ownerAttempt;
      if (
        ownerAttempt.hash !== system.hash ||
        (attempt &&
          (hosted?.attemptId !== attempt.attemptId ||
            hosted.acceptanceOrder !== attempt.acceptanceOrder))
      ) {
        return yield* makeZerospinError('system-spec-not-accepted');
      }

      pending = yield* joinOwnerStartup(
        ownerAttempt,
        Effect.gen(function* () {
          let pending = ownerAttempt;
          const attemptKey = ownerStartupAttemptKey(pending);
          if (!readSchedulerActivation(kv, attemptKey)) {
            // 2 — Service startup can yield to a competing deployment. Recheck the
            // pending record before visiting existing Aggregate instances.
            const startOwners = hosted
              ? hosted.owners !== null
              : !env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
            const schedules = [
              ...Object.values(system.aggregates),
              ...Object.values(system.services),
            ].some(owner => owner.scheduleDispatcher !== undefined);
            if (startOwners || schedules) {
              yield* initializeServices(
                systemId,
                system,
                pending,
                kv,
                db,
                !startOwners,
              );
            }
            yield* requireOwnerAttempt(kv, pending);
            if (startOwners || schedules) {
              const initialized = yield* initializeAggregateReleases({
                db,
                systemId,
                system,
                hosted,
                kv,
                pending,
                scheduledOnly: !startOwners,
              });
              pending = yield* completeOwnerStartup(db, {
                kv,
                pending,
                system,
                initialized,
              });
            }
          }
          yield* requireCurrentSystemSpec(db, system.hash);
          yield* requireOwnerAttempt(kv, pending);
          yield* activateScheduling({
            db,
            kv,
            system,
            systemId,
            pending,
            attemptKey,
          });
          return pending;
        }),
      );
      yield* requireCurrentSystemSpec(db, system.hash);
    }

    // 3 — After the remote calls, a newer initialization request must keep its own
    // recovery marker.
    yield* requireCurrentSystemSpec(db, system.hash);
    const current = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
    if (pending && current && !isEqual(current, pending)) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    if (pending && isEqual(kv.get(PENDING_OWNER_INITIALIZATION), pending)) {
      if (pending.hosted) {
        // The hosted receipt publishes readiness and retirement separately.
        db.transaction(() => {
          if (isEqual(kv.get(PENDING_OWNER_INITIALIZATION), pending)) {
            kv.delete(SCHEDULER_ACTIVATION_KEY);
            kv.delete(PENDING_OWNER_INITIALIZATION);
          }
        });
      } else {
        yield* activateInitializedOwners(db, { kv, system, pending });
      }
    }
    return [];
  },
  effect =>
    effect.pipe(
      Effect.catchIf(
        error =>
          isZerospinError(error) &&
          [
            'hosted-owner-adapter-refused',
            'selection-outcome-failed',
            'selection-outcome-mismatch',
            'selection-outcome-missing',
          ].includes(error.code),
        // Keep the failed owner's watermark for the next deployment.
        error => Effect.succeed([error.message]),
      ),
    ),
);

/** Publish local readiness and close declared groups under the exact owner-attempt guard. */
const activateInitializedOwners = makeTx(
  'SystemRepo.activateInitializedOwners',
)(function* (
  tx: ITx<typeof systemRepoDbConfig>,
  props: {
    kv: SyncKvStorage;
    system: ISystemSpec;
    pending: IOwnerInitialization;
  },
) {
  const { kv, system, pending } = props;
  yield* requireOwnerAttempt(kv, pending);
  yield* requireCurrentSystemSpec(tx, system.hash);
  if (!pending.hosted) {
    const { retained, acceptedPins } = yield* readAcceptedSystemSpecs(tx);
    const groups = yield* checkExecutableReleaseDependencies({
      spec: system,
      retained,
      acceptedPins,
      kv,
    });
    for (const group of groups) retireReleases(kv, group);
    recordSelectionReadiness(kv, system, 'ready');
    clearOwnerStartupCheckpoints(kv, pending);
  }
  kv.delete(SCHEDULER_ACTIVATION_KEY);
  kv.delete(PENDING_OWNER_INITIALIZATION);
});

export const initialize = makeFn('SystemRepo.initialize')(function* (props: {
  joinOwnerStartup: IJoinOwnerStartup;
  systemId: string;
  kv: DurableObjectStorage['kv'];
  db: IDb<typeof systemRepoDbConfig>;
  recoveryRegistry: Pick<IRecoveryRegistry, 'commitWithRecovery'>;
}) {
  const { systemId, recoveryRegistry, db, kv, joinOwnerStartup } = props;
  const system = yield* readInitializationSpec(db);
  const observed = yield* requireCurrentSystemSpec(db, system.hash).pipe(
    Effect.map(() =>
      db.transaction(() => {
        if (
          !env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY &&
          !kv.get(PENDING_OWNER_INITIALIZATION)
        ) {
          kv.put<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION, {
            hash: system.hash,
            localAttemptId: crypto.randomUUID(),
          });
        }
        return kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
      }),
    ),
    recoveryRegistry.commitWithRecovery,
  );
  return yield* initializeOwners({
    systemId,
    db,
    kv,
    joinOwnerStartup,
    ...(observed && { observed }),
    system,
  });
});
