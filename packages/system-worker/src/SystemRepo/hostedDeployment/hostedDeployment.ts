import type { IDb } from '@zerospin/core/drizzle/types';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import {
  getHostedReleases,
  matchesHostedReleases,
  validateHostedBundleManifest,
} from '../../hostedBundleManifest.js';
import {
  HostedDeploymentAttemptSchema,
  type IHostedDeploymentAttempt,
} from '../../hostedDeploymentAttempt.js';
import {
  commitHostedCatalog,
  HostedReleasePinSchema,
  HostedReleaseScopeSchema,
  prepareHostedCatalog,
  readHostedPins,
  readRetainedHostedOwners,
} from '../hostedCatalog.js';
import {
  hostedPlacement,
  pendingHostedAttemptPrefix,
} from '../hostedPlacement.js';
import {
  AGGREGATE_BRANCH_STORAGE_KEY,
  preflightAcceptedSystemSpec,
  SERVICE_BRANCH_STORAGE_KEY,
} from '../preflightAcceptedSystemSpec.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import {
  checkExecutableReleaseDependencies,
  ExecutableReleaseDependencyError,
  isDeclaredRetired,
} from '../retireRelease/readExecutableReleaseDependencies.js';
import { retireReleases } from '../retireRelease/retireRelease.js';
import { recordSelectionReadiness } from '../selectionReadiness.js';
import {
  PENDING_OWNER_INITIALIZATION,
  type IOwnerInitialization,
  type systemRepoDbConfig,
} from '../systemRepoDbConfig.js';

const moduleIntent = Schema.Struct({
  release: HostedReleaseScopeSchema.fields.release,
  buildSha256: HostedReleaseScopeSchema.fields.buildSha256,
});
const attempt = HostedDeploymentAttemptSchema.fields;
const candidate = {
  spec: SystemSpecSchema,
  modules: Schema.Array(moduleIntent),
};
const begin = Schema.Struct({
  action: Schema.Literal('begin'),
  ...candidate,
  ...attempt,
  expectedServingOrder: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  expectedCatalogOrder: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const inspect = Schema.Struct({
  action: Schema.Literal('inspect'),
  ...candidate,
});
const deploymentCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literal('read') }),
  begin,
  inspect,
  Schema.Struct({ action: Schema.Literal('receipt'), ...attempt }),
  Schema.Struct({
    action: Schema.Literal('commit'),
    ...attempt,
    pins: Schema.Array(HostedReleasePinSchema),
  }),
  Schema.Struct({
    action: Schema.Literal('fail'),
    ...attempt,
    reason: Schema.NonEmptyString,
  }),
]);
type ICommand = typeof deploymentCommand.Type;
type IModule = typeof moduleIntent.Type;
type IBegin = typeof begin.Type;
type IKv = DurableObjectStorage['kv'];
interface IServing {
  servingDeploymentId: string;
  servingAttemptId: string;
  servingOrder: number;
  catalogOrder: number;
  /** Installed pins can precede successful owner readiness. */
  specHash: string;
  activationPending?: true;
  activatingAttemptId?: string;
}
interface IReceipt {
  status: 'complete';
  outcome: 'reused' | 'activated' | 'failed' | 'superseded';
  deploymentId: string;
  reason?: string;
}
const servingKey = 'hosted-serving';
const receiptKey = (attemptId: string) =>
  'hosted-deployment-result:' + attemptId;
const superseded: IReceipt = {
  status: 'complete',
  outcome: 'superseded',
  deploymentId: '',
};
const initial: IServing = {
  servingDeploymentId: '',
  servingAttemptId: '',
  servingOrder: 0,
  catalogOrder: 0,
  specHash: '',
};
export function readHostedServing(kv: IKv) {
  return kv.get<IServing>(servingKey) ?? initial;
}

/** Scheduler activation keeps the installed attempt recoverable through its serving receipt. */
export function readScheduledHostedAttempt(kv: IKv) {
  const { activatingAttemptId, specHash } = readHostedServing(kv);
  if (activatingAttemptId === undefined) return undefined;
  const pending = kv.get<IBegin>(
    pendingHostedAttemptPrefix + activatingAttemptId,
  );
  if (!pending || pending.spec.hash !== specHash) {
    throw new Error('hosted-deployment-conflict');
  }
  const { aggregates, services } = pending.spec;
  if (
    Object.values(aggregates).some(
      owner => owner.scheduleDispatcher !== undefined,
    ) ||
    Object.values(services).some(
      owner => owner.scheduleDispatcher !== undefined,
    )
  ) {
    return pending;
  }
  return undefined;
}

/** Reconstruct the final commit from the installed scheduled catalog and pins. */
export function readHostedActivation(kv: IKv) {
  const pending = readScheduledHostedAttempt(kv);
  if (!pending) return undefined;
  const { attemptId, acceptanceOrder, spec } = pending;
  return {
    action: 'commit',
    attemptId,
    acceptanceOrder,
    pins: readHostedPins(kv, spec.hash),
  } satisfies ICommand;
}

// Retain a refused owner's startup checkpoints for the next catalog, without
// waking every second to replay the same terminal failure.
export function recoverableOwnerInitialization(kv: IKv) {
  const pending = kv.get<IOwnerInitialization>(PENDING_OWNER_INITIALIZATION);
  if (!pending?.hosted) return pending;
  const receipt = kv.get<{ result: IReceipt }>(
    receiptKey(pending.hosted.attemptId),
  );
  return receipt?.result.outcome === 'failed' ? undefined : pending;
}

function sameManifest<T extends IModule>(a: readonly T[], b: readonly T[]) {
  if (a.length !== b.length) return false;
  const indexed = new Map(b.map(item => [hostedPlacement(item.release), item]));
  return (
    indexed.size === b.length &&
    a.every(item => isEqual(item, indexed.get(hostedPlacement(item.release))))
  );
}

function matchesPinnedBuilds(
  modules: readonly IModule[],
  pins: readonly IModule[],
) {
  return sameManifest(
    modules,
    pins.map(({ release, buildSha256 }) => ({ release, buildSha256 })),
  );
}

function ownerLabel(release: IModule['release']) {
  return 'serviceName' in release
    ? `Service ${release.serviceName}@${release.serviceVersion}`
    : `Aggregate ${release.aggregateName}@${release.aggregateVersion}`;
}

/** Inspect all accepted builds and selections before any ordering or receipt writes. */
function checkHostedCandidate(
  db: IDb<typeof systemRepoDbConfig>,
  kv: IKv,
  command: typeof inspect.Type | IBegin,
) {
  const { spec, modules } = command;
  const builds = new Map(modules.map(m => [hostedPlacement(m.release), m]));
  const retainedOwners = readRetainedHostedOwners(kv);
  for (const { release, buildSha256 } of retainedOwners) {
    const submitted = builds.get(hostedPlacement(release));
    if (submitted && submitted.buildSha256 !== buildSha256) {
      return {
        reason: `Cannot change accepted release ${ownerLabel(release)}. Bump its version.`,
      };
    }
  }
  const pinned = readHostedPins(kv, spec.hash);
  if (pinned.length && !matchesPinnedBuilds(modules, pinned)) {
    return {
      reason:
        'The submitted executables differ from the accepted pins for this SystemSpec.',
    };
  }
  const compatibility = Effect.runSync(
    preflightAcceptedSystemSpec({
      db,
      kv,
      candidate: () => spec,
      hasAggregateBranchStorage: kv.get(AGGREGATE_BRANCH_STORAGE_KEY) === true,
      hasServiceBranchStorage: kv.get(SERVICE_BRANCH_STORAGE_KEY) === true,
    }).pipe(Effect.result),
  );
  if (Result.isFailure(compatibility)) {
    return {
      reason: compatibility.failure.message,
      dependencyRefusal:
        compatibility.failure instanceof ExecutableReleaseDependencyError,
    };
  }
  const { incumbentSystemSpec, acceptedOwnerReleases } = compatibility.success;
  const currentPins = readHostedPins(kv, readHostedServing(kv).specHash);
  const retained = new Map(
    retainedOwners.map(pin => [hostedPlacement(pin.release), pin]),
  );
  if (
    (incumbentSystemSpec &&
      !matchesHostedReleases(
        incumbentSystemSpec,
        currentPins.map(pin => pin.release),
      )) ||
    acceptedOwnerReleases.some(
      pin =>
        retained.get(hostedPlacement(pin.release))?.versionId !== pin.versionId,
    )
  ) {
    return {
      reason:
        'Cannot verify the installed Worker pins for the accepted SystemSpec.',
    };
  }
  return undefined;
}

export function decodeHostedDeployment(input: unknown): ICommand {
  const command = Schema.decodeUnknownSync(deploymentCommand)(input, {
    onExcessProperty: 'error',
  });
  // A first begin can provision the catalog without a separate inspect.
  if (command.action === 'inspect' || command.action === 'begin') {
    validateHostedBundleManifest(command);
  }
  return command;
}

/** Open the verified catalog for installation before publishing a successful deployment result. */
export async function hostedDeployment(props: {
  command: ICommand;
  resumeOnly?: true;
  db: IDb<typeof systemRepoDbConfig>;
  kv: IKv;
  systemId: string;
  commitWithRecovery: (persist: () => void) => Promise<void>;
  awaitReadiness: (
    spec: IBegin['spec'],
    attempt: IHostedDeploymentAttempt,
  ) => Promise<readonly string[]>;
}) {
  const { db, kv, command, systemId, commitWithRecovery, awaitReadiness } =
    props;

  const serving = readHostedServing(kv);
  const snapshot = () => ({
    servingOrder: serving.servingOrder,
    catalogOrder: serving.catalogOrder,
    pins: readHostedPins(kv, serving.specHash),
    retainedOwners: readRetainedHostedOwners(kv),
  });
  if (command.action === 'read') {
    return {
      ...snapshot(),
      specHash: serving.specHash,
      servingAttemptId: serving.servingAttemptId,
      servingDeploymentId: serving.servingDeploymentId,
    };
  }
  if (command.action === 'inspect') {
    const refusal = checkHostedCandidate(db, kv, command);
    if (refusal) {
      return { status: 'incompatible', reason: refusal.reason } as const;
    }
    return { status: 'inspected', snapshot: snapshot() } as const;
  }

  const { attemptId, acceptanceOrder } = command;
  const key = receiptKey(attemptId);
  const pendingKey = pendingHostedAttemptPrefix + attemptId;
  const result = (receipt: IReceipt) => {
    const { servingOrder, servingDeploymentId, servingAttemptId } =
      readHostedServing(kv);
    return { ...receipt, servingOrder, servingDeploymentId, servingAttemptId };
  };
  const completed = () => {
    const stored = kv.get<{ order: number; result: IReceipt }>(key);
    if (stored && stored.order !== acceptanceOrder) {
      throw new Error('hosted-deployment-conflict');
    }
    if (stored) return result(stored.result);
    const { servingOrder } = readHostedServing(kv);
    if (acceptanceOrder === servingOrder) {
      throw new Error('hosted-deployment-conflict');
    }
    if (acceptanceOrder < servingOrder) return result(superseded);
    return undefined;
  };
  const complete = (receipt: IReceipt) => {
    kv.put(key, { order: acceptanceOrder, result: receipt });
    kv.delete(pendingKey);
    return result(receipt);
  };
  const fail = (reason: string) =>
    db.transaction(() =>
      complete({
        status: 'complete',
        outcome: 'failed',
        deploymentId: '',
        reason,
      }),
    );
  const existing = completed();
  if (existing) return existing;
  const pending = kv.get<IBegin>(pendingKey);
  if (pending && pending.acceptanceOrder !== acceptanceOrder) {
    throw new Error('hosted-deployment-conflict');
  }
  if (command.action === 'receipt') return { status: 'pending' } as const;
  const resuming = serving.activatingAttemptId === attemptId;
  if (props.resumeOnly && !resuming) {
    return { status: 'pending' } as const;
  }
  if (command.action === 'fail') {
    // Once the catalog is registered, only readiness can decide the attempt.
    if (resuming) return { status: 'pending' } as const;
    return fail(command.reason);
  }
  if (serving.activatingAttemptId && !resuming) {
    return { status: 'pending' } as const;
  }
  // Failed readiness can leave new pins without advancing the serving order.
  // Only an active retry has already registered its own inspected catalog.
  const stale = (preparation: IBegin) =>
    !resuming &&
    (preparation.expectedServingOrder !== serving.servingOrder ||
      preparation.expectedCatalogOrder !== serving.catalogOrder);
  if (command.action === 'begin') {
    if (
      pending &&
      (!sameManifest(command.modules, pending.modules) ||
        !isEqual(command.spec, pending.spec))
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    if (stale(command)) {
      return { status: 'retryPreparation' } as const;
    }
    if (!resuming) {
      const refusal = checkHostedCandidate(db, kv, command);
      if (refusal) {
        // A fresh dependency refusal has no pending attempt to settle. Once begin
        // has written a pending attempt, keep the ordered receipt on refusal.
        if (!pending && refusal.dependencyRefusal) {
          return { status: 'incompatible', reason: refusal.reason } as const;
        }
        return fail(refusal.reason);
      }
      kv.put(pendingKey, command);
    }
    return { status: 'ready' } as const;
  }

  const { pins } = command;
  if (!pending || !matchesPinnedBuilds(pending.modules, pins)) {
    throw new Error('hosted-deployment-conflict');
  }
  if (stale(pending)) {
    return { status: 'retryPreparation' } as const;
  }
  const { spec } = pending;
  const sameSelection =
    serving.specHash === spec.hash &&
    sameManifest(readHostedPins(kv, serving.specHash), pins);
  if (resuming && !sameSelection) throw new Error('hosted-deployment-conflict');
  const reused = !serving.activationPending && sameSelection;
  // A later accepted attempt can enroll Services, then fail readiness. An older
  // eligible attempt must still be able to install its catalog after that failure.
  const catalogOrder =
    reused || resuming ? serving.catalogOrder : serving.catalogOrder + 1;
  if (!resuming) {
    // A failed activation may have installed new immutable pins since begin.
    validateHostedBundleManifest(pending);
    const refusal = checkHostedCandidate(db, kv, pending);
    if (refusal) return fail(refusal.reason);
    const prepared = reused
      ? undefined
      : Effect.runSync(prepareHostedCatalog({ db, kv, systemId, spec, pins }));
    // SystemRepo holds its input gate through the alarm write and catalog transaction.
    await commitWithRecovery(() =>
      db.transaction(tx => {
        if (
          !isEqual(readHostedServing(kv), serving) ||
          !isEqual(kv.get(pendingKey), pending)
        ) {
          throw new Error('hosted-deployment-conflict');
        }
        // Pending attempts and retirement markers can change while recovery is armed.
        const { retained, acceptedPins } = Effect.runSync(
          readAcceptedSystemSpecs(tx),
        );
        Effect.runSync(
          checkExecutableReleaseDependencies({
            spec,
            retained,
            acceptedPins,
            kv,
          }),
        );
        const attempt = { attemptId, acceptanceOrder, catalogOrder };
        if (prepared) commitHostedCatalog(tx, kv, prepared, attempt);
        kv.put<IServing>(servingKey, {
          ...serving,
          catalogOrder,
          specHash: spec.hash,
          activatingAttemptId: attemptId,
          ...(!reused && { activationPending: true }),
        });
      }),
    );
  }
  // A lost acknowledgement leaves the exact selection resumable by the Organization.
  const failures = await awaitReadiness(spec, {
    attemptId,
    acceptanceOrder,
  });
  const declaresRetirement = getHostedReleases(spec).some(release =>
    isDeclaredRetired(spec, release),
  );
  const activate = () =>
    db.transaction(tx => {
      const decided = completed();
      if (decided) return decided;
      const { activatingAttemptId, ...installed } = readHostedServing(kv);
      if (
        activatingAttemptId !== attemptId ||
        installed.catalogOrder !== catalogOrder ||
        readCurrentSystemSpecHash(db) !== spec.hash
      ) {
        throw new Error('hosted-deployment-conflict');
      }
      const failReadiness = (reason: string) => {
        kv.put(servingKey, installed);
        return complete({
          status: 'complete',
          outcome: 'failed',
          deploymentId: '',
          reason,
        });
      };
      if (failures.length > 0) return failReadiness(failures.join('\n'));
      if (declaresRetirement) {
        const retirement = Effect.runSync(
          Effect.gen(function* () {
            const { retained, acceptedPins } =
              yield* readAcceptedSystemSpecs(tx);
            return yield* checkExecutableReleaseDependencies({
              spec,
              retained,
              acceptedPins,
              kv,
            });
          }).pipe(Effect.result),
        );
        if (Result.isFailure(retirement)) {
          return failReadiness(retirement.failure.message);
        }
        // Access closes in the same transaction that publishes the ready selection.
        for (const group of retirement.success) retireReleases(kv, group);
      }
      recordSelectionReadiness(kv, spec, 'ready');
      const deploymentId = reused
        ? serving.servingDeploymentId
        : crypto.randomUUID();
      kv.put<IServing>(servingKey, {
        specHash: spec.hash,
        servingOrder: acceptanceOrder,
        catalogOrder,
        servingAttemptId: reused ? serving.servingAttemptId : attemptId,
        servingDeploymentId: deploymentId,
      });
      // Only successful activation or reuse releases older attempts' retirement blockers.
      for (const [otherKey, other] of kv.list<IBegin>({
        prefix: pendingHostedAttemptPrefix,
      })) {
        if (other.acceptanceOrder < acceptanceOrder) {
          kv.delete(otherKey);
        }
      }
      return complete({
        status: 'complete',
        outcome: reused ? 'reused' : 'activated',
        deploymentId,
      });
    });
  if (!declaresRetirement) return activate();
  // Owner readiness can outlive the startup alarm. Arm recovery again
  // before exposing a new durable retirement group.
  let receipt: ReturnType<typeof activate> | undefined;
  await commitWithRecovery(() => {
    receipt = activate();
  });
  return receipt!;
}
