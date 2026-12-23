import { AuthoredNameSchema } from '@zerospin/core/declaration/AuthoredNameSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { validateHostedBundleManifest } from '../../hostedBundleManifest.js';
import {
  HostedDeploymentAttemptSchema,
  type IHostedDeploymentAttempt,
} from '../../hostedDeploymentAttempt.js';
import {
  hostedPlacement,
  pendingHostedCutoverKey,
} from '../hostedAgentWakeGate.js';
import {
  commitHostedCatalog,
  hasHostedPin,
  prepareHostedCatalog,
  readHostedPins,
  readRetainedHostedOwners,
  writeHostedPins,
  type IHostedReleaseScope,
} from '../hostedCatalog.js';
import { findAuthoredNameConflict } from '../registerSystemSpec/authoredNameReservations.js';
import { checkAgentSelections } from '../registerSystemSpec/checkAgentSelections.js';
import { checkSystemSpecCompatibility } from '../registerSystemSpec/checkSystemSpecCompatibility.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { retryFailedAggregateInstallations } from '../registerSystemSpec/recordAgentInstallations.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import { checkExecutableReleaseDependencies } from '../retireRelease/readExecutableReleaseDependencies.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import {
  hasHostedProgram,
  prepareHostedProgram,
  pruneHostedPrograms,
  readHostedProgram,
} from './hostedPrograms.js';

const aggregate = {
  aggregateName: AuthoredNameSchema,
  aggregateVersion: VersionSchema,
};
const service = {
  serviceName: AuthoredNameSchema,
  serviceVersion: VersionSchema,
};
const agent = { agentName: AuthoredNameSchema, agentVersion: VersionSchema };
const release = Schema.Union([
  Schema.Struct({ ...aggregate, ...agent }),
  Schema.Struct({ ...service, ...agent }),
  Schema.Struct(aggregate),
  Schema.Struct(service),
]);
const build = {
  release,
  buildSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)),
};
const moduleIntent = Schema.Struct(build);
const pin = Schema.Struct({
  ...build,
  installationId: Schema.String.check(Schema.isUUID()),
  versionId: Schema.NonEmptyString,
  namespaceIds: Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString),
});
const attempt = HostedDeploymentAttemptSchema.fields;
const candidate = {
  ...attempt,
  configurations: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Unknown),
  ),
  recover: Schema.optionalKey(Schema.Boolean),
  expectedServingOrder: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
  spec: SystemSpecSchema,
  modules: Schema.Array(moduleIntent),
};
const begin = Schema.Struct({ action: Schema.Literal('begin'), ...candidate });
const inspect = Schema.Struct({
  action: Schema.Literal('inspect'),
  ...candidate,
});
const deploymentCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literal('read') }),
  Schema.Struct({
    action: Schema.Literal('saveProgram'),
    buildSha256: build.buildSha256,
    javascript: Schema.String,
  }),
  Schema.Struct({
    action: Schema.Literal('readProgram'),
    buildSha256: build.buildSha256,
  }),
  Schema.Struct({ action: Schema.Literal('resume'), ...attempt }),
  begin,
  inspect,
  Schema.Struct({ action: Schema.Literal('receipt'), ...attempt }),
  Schema.Struct({ action: Schema.Literal('acknowledge'), ...attempt }),
  Schema.Struct({
    action: Schema.Literal('settleWrites'),
    ...attempt,
    release,
    revision: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({ action: Schema.Literal('rejectPreparation'), ...attempt }),
  Schema.Struct({
    action: Schema.Literal('rejectLive'),
    ...attempt,
    writeId: Schema.String.check(Schema.isUUID()),
    revision: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal('claimWrite'),
    restore: Schema.optionalKey(Schema.Boolean),
    ...attempt,
    writeId: Schema.String.check(Schema.isUUID()),
    release,
    revision: Schema.NullOr(Schema.NonEmptyString),
  }),
  Schema.Struct({
    action: Schema.Literal('rejectWrite'),
    ...attempt,
    writeId: Schema.String.check(Schema.isUUID()),
  }),
  Schema.Struct({
    action: Schema.Literal('observePin'),
    ...attempt,
    pin,
    revision: Schema.NonEmptyString,
  }),
  Schema.Struct({
    action: Schema.Literal('commit'),
    ...attempt,
    pins: Schema.Array(pin),
  }),
  Schema.Struct({
    action: Schema.Literal('abort'),
    ...attempt,
    pins: Schema.Array(pin),
  }),
]);
type ICommand = typeof deploymentCommand.Type;
type IPin = typeof pin.Type;
type IModule = typeof moduleIntent.Type;
type IBegin = typeof begin.Type;
interface IServing {
  servingDeploymentId: string;
  servingAttemptId: string;
  servingOrder: number;
  specHash: string;
  pins: readonly IPin[];
  /** Pins describe the installed Workers. Only a completed activation advances the serving identity. */
  activationPending?: true;
}
interface IReceipt {
  status: 'complete';
  outcome: 'reused' | 'activated' | 'failed' | 'superseded';
  deploymentId: string;
  reason?: string;
}
interface IHostedWrite extends IModule {
  writeId: string;
  revision: string | null;
}
interface IPending {
  displaced?: IPending;
  intent: IBegin;
  configurations?: Readonly<Record<string, unknown>>;
  paused: readonly string[];
  verifiedPins?: readonly IPin[];
  writes?: readonly IHostedWrite[];
  observed?: readonly IPin[];
  rejected?: boolean;
  failedWrites?: readonly IHostedWrite[];
}
type IKv = DurableObjectStorage['kv'];
const servingKey = 'hosted-serving';
const pendingKey = pendingHostedCutoverKey;
const receiptKey = (attemptId: string) =>
  'hosted-deployment-result:' + attemptId;
const initial: IServing = {
  servingDeploymentId: '',
  servingAttemptId: '',
  servingOrder: 0,
  specHash: '',
  pins: [],
};
export function readPendingHostedSpec(kv: IKv, attemptId: string) {
  const pending = kv.get<IPending>(pendingKey);
  return pending?.intent.attemptId === attemptId
    ? pending.intent.spec
    : undefined;
}
export function readHostedServing(kv: IKv) {
  return kv.get<IServing>(servingKey) ?? initial;
}

/** An issued conditional installation may keep an existing alarm pending until commit or restore. */
export function isPendingHostedAgentInstallation(
  kv: IKv,
  scope: IHostedReleaseScope,
  versionId: string,
) {
  if (!('agentName' in scope.release)) return false;
  const pending = kv.get<IPending>(pendingKey);
  const placement = hostedPlacement(scope.release);
  if (!pending?.paused.includes(placement)) return false;
  const observed = pending.observed?.filter(
    pin => pin.installationId === scope.installationId,
  );
  if (observed?.length) return hasHostedPin(scope, versionId, observed);
  return [...(pending.writes ?? []), ...(pending.failedWrites ?? [])].some(
    write =>
      write.writeId === scope.installationId &&
      write.buildSha256 === scope.buildSha256 &&
      isEqual(write.release, scope.release),
  );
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

export const decodeHostedDeployment = (input: unknown): ICommand =>
  Schema.decodeUnknownSync(deploymentCommand)(input, {
    onExcessProperty: 'error',
  });

/** Open the verified catalog for installation before publishing a successful deployment result. */
export async function hostedDeployment(props: {
  command: ICommand;
  db: IDb<typeof systemRepoDbConfig>;
  kv: IKv;
  systemId: string;
  commitWithRecovery: (persist: () => void) => Promise<void>;
  awaitReadiness: (
    spec: IBegin['spec'],
    retryFailed: boolean,
    attempt: IHostedDeploymentAttempt,
  ) => Promise<readonly string[]>;
}) {
  const { db, kv, command, systemId, commitWithRecovery, awaitReadiness } =
    props;
  if (command.action === 'readProgram') {
    return readHostedProgram(kv, command.buildSha256);
  }
  if (command.action === 'saveProgram') {
    const writes = await prepareHostedProgram(
      kv,
      command.buildSha256,
      command.javascript,
    );
    if (writes) {
      db.transaction(() => {
        const pending = kv.get<IPending>(pendingKey);
        const active = [
          ...readHostedServing(kv).pins,
          ...(pending?.intent.modules ?? []),
          ...(pending?.displaced?.intent.modules ?? []),
        ];
        pruneHostedPrograms(kv, active, Date.now() - 10 * 60_000);
        writes();
      });
    }
    return { status: 'ready' } as const;
  }
  const serving = readHostedServing(kv);
  const pending = kv.get<IPending>(pendingKey);
  const snapshot = () => ({
    servingDeploymentId: serving.servingDeploymentId,
    servingAttemptId: serving.servingAttemptId,
    servingOrder: serving.servingOrder,
    specHash: serving.specHash,
    pins: serving.pins,
    retainedOwners: readRetainedHostedOwners(kv),
    configurations: pending?.configurations ?? {},
    savedBuilds: serving.pins
      .map(pin => pin.buildSha256)
      .filter(hash => hasHostedProgram(kv, hash)),
    pendingAttemptId: pending?.intent.attemptId ?? '',
    pendingOrder: pending?.intent.acceptanceOrder ?? 0,
    rejected: pending?.rejected === true,
    repairPins: pending?.observed ?? [],
    failedWriteIds: pending?.failedWrites?.map(write => write.writeId) ?? [],
    claims: (pending?.writes ?? []).map(({ writeId, revision, release }) => ({
      writeId,
      revision,
      release,
    })),
    outstanding:
      pending?.intent.modules.filter(m =>
        pending.writes?.some(
          write =>
            hostedPlacement(write.release) === hostedPlacement(m.release),
        ),
      ) ?? [],
  });
  if (command.action === 'read') return snapshot();
  const { attemptId, acceptanceOrder } = command;
  const key = receiptKey(attemptId);
  const stored = kv.get<{ order: number; result: IReceipt }>(key);
  const result = (receipt: IReceipt) => {
    const { servingOrder, servingDeploymentId, servingAttemptId } =
      readHostedServing(kv);
    return { ...receipt, servingOrder, servingDeploymentId, servingAttemptId };
  };
  if (stored) {
    if (stored.order !== acceptanceOrder) {
      throw new Error('hosted-deployment-conflict');
    }
    if (command.action === 'acknowledge') {
      kv.delete('hosted-recovery:' + attemptId);
    }
    return result(stored.result);
  }
  if (
    (command.action === 'inspect' || command.action === 'begin') &&
    pending?.intent.attemptId === attemptId &&
    (!isEqual(pending.intent.modules, command.modules) ||
      !isEqual(pending.intent.spec, command.spec) ||
      pending.intent.acceptanceOrder !== acceptanceOrder)
  ) {
    throw new Error('hosted-deployment-conflict');
  }
  if (acceptanceOrder <= serving.servingOrder) {
    if (acceptanceOrder === serving.servingOrder) {
      throw new Error('hosted-deployment-conflict');
    }
    const receipt: IReceipt = {
      status: 'complete',
      outcome: 'superseded',
      deploymentId: '',
    };
    kv.put(key, { order: acceptanceOrder, result: receipt });
    return result(receipt);
  }
  if (command.action === 'resume') {
    if (
      pending?.intent.attemptId !== attemptId ||
      pending.intent.acceptanceOrder !== acceptanceOrder
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    return {
      status: 'pending',
      intent: pending.intent,
      rejected: pending.rejected === true,
    } as const;
  }
  if (command.action === 'receipt' || command.action === 'acknowledge') {
    throw new Error('hosted-deployment-incomplete');
  }
  if (command.action === 'rejectPreparation') {
    if (pending?.intent.attemptId === attemptId) {
      if (pending.intent.acceptanceOrder !== acceptanceOrder) {
        throw new Error('hosted-deployment-conflict');
      }
      return pending.rejected
        ? ({ status: 'rejected' } as const)
        : ({ status: 'ready' } as const);
    }
    const receipt: IReceipt = {
      status: 'complete',
      outcome: 'failed',
      deploymentId: '',
      reason: 'The provider rejected the candidate Agent upload.',
    };
    kv.put(key, { order: acceptanceOrder, result: receipt });
    return result(receipt);
  }
  if (command.action === 'inspect' || command.action === 'begin') {
    validateHostedBundleManifest(
      command.spec,
      command.modules.map(m => m.release),
    );
    const pinned = readHostedPins(kv, command.spec.hash);
    const changedOwner = readRetainedHostedOwners(kv).find(old => {
      return command.modules.some(
        m =>
          isEqual(m.release, old.release) && m.buildSha256 !== old.buildSha256,
      );
    });
    const changedSnapshot =
      pinned.length > 0 && !matchesPinnedBuilds(command.modules, pinned);
    const { retained } = Effect.runSync(readAcceptedSystemSpecs(db));
    const nameConflict = findAuthoredNameConflict(kv, command.spec);
    const compatibility = Effect.runSync(
      checkExecutableReleaseDependencies(command.spec, kv).pipe(
        Effect.andThen(() =>
          checkSystemSpecCompatibility(command.spec, retained),
        ),
        Effect.andThen(() =>
          checkAgentSelections(
            command.spec,
            retained,
            readCurrentSystemSpecHash(db),
          ),
        ),
        Effect.result,
      ),
    );
    let reason: string | undefined;
    if (nameConflict) {
      reason = nameConflict.message;
    } else if (changedOwner) {
      reason = 'Cannot change the executable of an accepted owner release.';
    } else if (changedSnapshot) {
      reason =
        'The submitted executables differ from the accepted pins for this SystemSpec.';
    } else if (Result.isFailure(compatibility)) {
      if (
        compatibility.failure.code !== 'system-spec-version-mismatch' &&
        compatibility.failure.code !== 'owner-release-retired'
      ) {
        throw compatibility.failure;
      }
      reason = compatibility.failure.message;
    }
    if (reason) {
      const receipt: IReceipt = {
        status: 'complete',
        outcome: 'failed',
        deploymentId: '',
        reason,
      };
      kv.put(key, { order: acceptanceOrder, result: receipt });
      return result(receipt);
    }
    if (command.action === 'inspect') {
      return { status: 'inspected' as const, snapshot: snapshot() };
    }
  }
  const transferring =
    pending !== undefined && pending.intent.attemptId !== attemptId;
  if (transferring) {
    if (
      command.action !== 'begin' ||
      acceptanceOrder <= pending.intent.acceptanceOrder ||
      pending.displaced ||
      pending.writes?.length
    ) {
      throw new Error('hosted-deployment-busy');
    }
    // A newer reuse may take the guard before the old attempt changes any Worker.
    // Only its verified commit advances the serving order and supersedes the old attempt.
    const canTransfer =
      pending.verifiedPins ||
      (pending.rejected
        ? kv.get(receiptKey(pending.intent.attemptId))
        : !pending.observed?.length &&
          command.spec.hash === serving.specHash &&
          matchesPinnedBuilds(command.modules, serving.pins));
    if (!canTransfer) throw new Error('hosted-deployment-busy');
  }
  if (command.action === 'begin') {
    const { expectedServingOrder, recover, configurations, ...intent } =
      command;
    if (pending && !transferring) {
      if (!isEqual(pending.intent, intent)) {
        throw new Error('hosted-deployment-conflict');
      }
      return pending.rejected
        ? ({ status: 'rejected' } as const)
        : ({ status: 'ready' } as const);
    }
    // The Agent at the stable address may have changed during preparation.
    if (
      expectedServingOrder !== undefined &&
      serving.servingOrder !== expectedServingOrder
    ) {
      return { status: 'retryPreparation' } as const;
    }
    const next = new Map(
      command.modules.map(m => [hostedPlacement(m.release), m]),
    );
    const paused = new Set<string>(pending?.rejected ? pending.paused : []);
    for (const changed of pending?.observed ?? []) {
      const address = hostedPlacement(changed.release);
      if (
        serving.pins.some(p => hostedPlacement(p.release) === address) &&
        !next.has(address)
      ) {
        throw new Error('hosted-deployment-repair-required');
      }
    }
    for (const old of serving.pins) {
      const addr = hostedPlacement(old.release);
      const m = next.get(addr);
      if (
        isEqual(m?.release, old.release) &&
        m?.buildSha256 === old.buildSha256
      ) {
        continue;
      }
      if ('agentName' in old.release) {
        // A verified installation may have changed the incumbent before its serving order advanced.
        // A replacement must be able to restore that exact installation if provider writes fail.
        if (m && recover && !configurations?.[old.installationId]) {
          return { status: 'retryPreparation' } as const;
        }
        paused.add(addr);
      }
    }
    for (const m of command.modules) {
      if (
        'agentName' in m.release &&
        !serving.pins.some(
          old => hostedPlacement(old.release) === hostedPlacement(m.release),
        )
      ) {
        paused.add(hostedPlacement(m.release));
      }
    }
    if (
      recover &&
      [
        ...command.modules,
        ...serving.pins.filter(pin => configurations?.[pin.installationId]),
      ].some(module => !hasHostedProgram(kv, module.buildSha256))
    ) {
      return { status: 'retryPreparation' } as const;
    }
    const persist = () =>
      db.transaction(() => {
        if (transferring && pending.verifiedPins) {
          // The installed selection can be replaced or removed even if its snapshot never finishes.
          const receipt: IReceipt = {
            status: 'complete',
            outcome: 'failed',
            deploymentId: '',
            reason: 'A newer deployment interrupted Agent activation.',
          };
          kv.put(receiptKey(pending.intent.attemptId), {
            order: pending.intent.acceptanceOrder,
            result: receipt,
          });
        }
        if (recover) {
          kv.put('hosted-recovery:' + attemptId, {
            attemptId,
            acceptanceOrder,
            hash: command.spec.hash,
            retryAt: Date.now() + 30_000,
          });
        }
        kv.put<IPending>(pendingKey, {
          intent,
          configurations: configurations ?? {},
          paused: [...paused],
          observed: pending?.observed ?? [],
          ...(transferring && !pending.rejected && !pending.verifiedPins
            ? { displaced: pending }
            : {}),
        });
      });
    if (recover) await commitWithRecovery(persist);
    else persist();
    return { status: 'ready' } as const;
  }
  if (pending?.intent.acceptanceOrder !== acceptanceOrder) {
    throw new Error('hosted-deployment-conflict');
  }
  if (command.action === 'settleWrites') {
    if (!pending.rejected) throw new Error('hosted-deployment-conflict');
    const placement = hostedPlacement(command.release);
    if (
      command.revision === null &&
      (serving.pins.some(pin => hostedPlacement(pin.release) === placement) ||
        pending.writes?.some(
          write =>
            hostedPlacement(write.release) === placement &&
            write.revision !== null,
        ))
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    kv.put<IPending>(pendingKey, {
      ...pending,
      writes: (pending.writes ?? []).filter(
        write =>
          hostedPlacement(write.release) !== placement ||
          (command.revision !== null && write.revision === command.revision),
      ),
    });
    return { status: 'ready' } as const;
  }
  if (command.action === 'claimWrite') {
    if (pending.verifiedPins) throw new Error('hosted-deployment-conflict');
    if (
      !('agentName' in command.release) &&
      readRetainedHostedOwners(kv).some(pin =>
        isEqual(pin.release, command.release),
      )
    ) {
      throw new Error('hosted-owner-release-pin-conflict');
    }
    if (pending.rejected && !command.restore) {
      return { status: 'rejected' } as const;
    }
    const modules = command.restore ? serving.pins : pending.intent.modules;
    const module = modules.find(entry =>
      isEqual(entry.release, command.release),
    );
    if (
      !module ||
      (command.restore &&
        (!pending.rejected ||
          !('agentName' in command.release) ||
          !pending.paused.includes(hostedPlacement(command.release))))
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    const claim = {
      release: module.release,
      buildSha256: module.buildSha256,
      writeId: command.writeId,
      revision: command.revision,
    };
    const writes = pending.writes ?? [];
    const duplicate = writes.find(w => w.writeId === claim.writeId);
    if (duplicate && !isEqual(duplicate, claim)) {
      throw new Error('hosted-deployment-conflict');
    }
    if (!duplicate) {
      kv.put<IPending>(pendingKey, { ...pending, writes: [...writes, claim] });
    }
    return { status: 'ready' } as const;
  }
  if (command.action === 'rejectLive' || command.action === 'rejectWrite') {
    const writes = pending.writes ?? [];
    const claim = writes.find(write => write.writeId === command.writeId);
    let rejection: Pick<IPending, 'writes' | 'failedWrites'>;
    if (command.action === 'rejectLive') {
      if (
        !claim ||
        claim.revision === command.revision ||
        pending.verifiedPins
      ) {
        throw new Error('hosted-deployment-conflict');
      }
      rejection = {
        failedWrites: [...(pending.failedWrites ?? []), claim],
        writes: writes.filter(
          write =>
            hostedPlacement(write.release) !== hostedPlacement(claim.release) ||
            write.revision === command.revision,
        ),
      };
    } else {
      // A sibling may already have proven this conditional request impossible via newer provider bytes.
      if (!claim) return { status: 'ready' } as const;
      rejection = { writes: writes.filter(write => write !== claim) };
    }
    await commitWithRecovery(() =>
      db.transaction(() => {
        if (!isEqual(kv.get(pendingKey), pending)) {
          throw new Error('hosted-deployment-conflict');
        }
        kv.put('hosted-recovery:' + attemptId, {
          attemptId,
          acceptanceOrder,
          hash: pending.intent.spec.hash,
        });
        kv.put<IPending>(pendingKey, {
          ...pending,
          rejected: true,
          ...rejection,
        });
      }),
    );
    return command.action === 'rejectLive'
      ? ({ status: 'rejected' } as const)
      : ({ status: 'ready' } as const);
  }
  if (command.action === 'observePin') {
    if (
      !pending.intent.modules.some(
        m =>
          isEqual(m.release, command.pin.release) &&
          m.buildSha256 === command.pin.buildSha256,
      )
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    const address = hostedPlacement(command.pin.release);
    const writes = (pending.writes ?? []).filter(
      w =>
        hostedPlacement(w.release) !== address ||
        w.revision === command.revision,
    );
    const observed = (pending.observed ?? []).filter(
      p => hostedPlacement(p.release) !== address,
    );
    if (!serving.pins.some(p => isEqual(p, command.pin))) {
      observed.push(command.pin);
    }
    kv.put<IPending>(pendingKey, { ...pending, writes, observed });
    return { status: 'ready' } as const;
  }
  if (command.action === 'abort') {
    if (!pending.rejected || pending.verifiedPins || pending.writes?.length) {
      throw new Error('hosted-deployment-busy');
    }
    const selection = ({ release, buildSha256, namespaceIds }: IPin) => ({
      release,
      buildSha256,
      namespaceIds,
    });
    if (
      !sameManifest(serving.pins.map(selection), command.pins.map(selection)) ||
      serving.pins.some(
        old =>
          !pending.paused.includes(hostedPlacement(old.release)) &&
          !command.pins.some(pin => isEqual(pin, old)),
      )
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    const receipt: IReceipt = {
      status: 'complete',
      outcome: 'failed',
      deploymentId: '',
      reason:
        'The provider rejected a release. The serving deployment was verified.',
    };
    db.transaction(() => {
      if (serving.specHash) writeHostedPins(kv, serving.specHash, command.pins);
      kv.put<IServing>(servingKey, { ...serving, pins: command.pins });
      // A failed reuse cannot supersede the verified older intent it interrupted.
      if (pending.displaced) kv.put(pendingKey, pending.displaced);
      else kv.delete(pendingKey);
      pruneHostedPrograms(kv, [
        ...command.pins,
        ...(pending.displaced?.intent.modules ?? []),
      ]);
      kv.put(key, { order: acceptanceOrder, result: receipt });
    });
    return result(receipt);
  }
  if (pending.rejected) return { status: 'rejected' } as const;
  if (pending.writes?.length) throw new Error('hosted-deployment-busy');
  const { pins } = command;
  if (!matchesPinnedBuilds(pending.intent.modules, pins)) {
    throw new Error('hosted-deployment-conflict');
  }
  const reused =
    !serving.activationPending &&
    serving.specHash === pending.intent.spec.hash &&
    sameManifest(serving.pins, pins);
  if (pending.verifiedPins && !sameManifest(pending.verifiedPins, pins)) {
    throw new Error('hosted-deployment-conflict');
  }
  const prepared =
    reused || pending.verifiedPins
      ? undefined
      : await Effect.runPromise(
          prepareHostedCatalog(
            db,
            kv,
            systemId,
            pending.intent.spec,
            pins.map(({ release, versionId, buildSha256, installationId }) => ({
              release,
              versionId,
              buildSha256,
              installationId,
            })),
          ),
        );
  if (!pending.verifiedPins) {
    await commitWithRecovery(() =>
      db.transaction(tx => {
        const current = kv.get<IPending>(pendingKey);
        if (!isEqual(current, pending)) {
          throw new Error('hosted-deployment-conflict');
        }
        // Owners and Agents need their exact pins to register. Publish success only
        // after materialization and each affected Chain's activation acknowledgement.
        if (prepared) {
          commitHostedCatalog(tx, kv, prepared, { attemptId, acceptanceOrder });
          kv.put<IServing>(servingKey, {
            ...serving,
            specHash: prepared.spec.hash,
            pins,
            activationPending: true,
          });
        }
        retryFailedAggregateInstallations(kv, pending.intent.spec, {
          attemptId,
          acceptanceOrder,
        });
        kv.put<IPending>(pendingKey, {
          ...pending,
          verifiedPins: pins,
          paused: [],
          observed: [],
        });
      }),
    );
  }
  const failures = await awaitReadiness(
    pending.intent.spec,
    !pending.verifiedPins,
    { attemptId, acceptanceOrder },
  );
  return db.transaction(() => {
    const current = kv.get<IPending>(pendingKey);
    const completed = kv.get<{ order: number; result: IReceipt }>(key);
    if (completed) return result(completed.result);
    if (
      current?.intent.attemptId !== attemptId ||
      current.intent.acceptanceOrder !== acceptanceOrder ||
      readCurrentSystemSpecHash(db) !== pending.intent.spec.hash ||
      !sameManifest(current.verifiedPins ?? [], pins)
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    if (failures.length > 0) {
      const receipt: IReceipt = {
        status: 'complete',
        outcome: 'failed',
        deploymentId: '',
        reason: failures.join('\n'),
      };
      kv.put(key, { order: acceptanceOrder, result: receipt });
      kv.delete(pendingKey);
      return result(receipt);
    }
    const deploymentId = reused
      ? serving.servingDeploymentId
      : crypto.randomUUID();
    const receipt: IReceipt = {
      status: 'complete',
      outcome: reused ? 'reused' : 'activated',
      deploymentId,
    };
    kv.put<IServing>(servingKey, {
      pins,
      specHash: pending.intent.spec.hash,
      servingOrder: acceptanceOrder,
      servingAttemptId: reused ? serving.servingAttemptId : attemptId,
      servingDeploymentId: deploymentId,
    });
    kv.put(key, { order: acceptanceOrder, result: receipt });
    kv.delete(pendingKey);
    pruneHostedPrograms(kv, pins);
    return result(receipt);
  });
}
