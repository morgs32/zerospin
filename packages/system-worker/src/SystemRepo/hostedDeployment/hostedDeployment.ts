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
  hostedPlacement,
  pendingHostedCutoverKey,
} from '../hostedAgentWakeGate.js';
import {
  commitHostedCatalog,
  prepareHostedCatalog,
  readHostedPins,
} from '../hostedCatalog.js';
import { checkAgentSelections } from '../registerSystemSpec/checkAgentSelections.js';
import { checkSystemSpecCompatibility } from '../registerSystemSpec/checkSystemSpecCompatibility.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { recordAgentRetirements } from '../registerSystemSpec/recordAgentRetirements.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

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
const attempt = {
  attemptId: Schema.String.check(
    Schema.isPattern(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu),
  ),
  acceptanceOrder: VersionSchema,
};
const candidate = {
  ...attempt,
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
  begin,
  inspect,
  Schema.Struct({
    action: Schema.Literal('claimWrite'),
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
}
interface IReceipt {
  status: 'complete';
  outcome: 'reused' | 'activated' | 'failed' | 'superseded';
  deploymentId: string;
  reason?: string;
}
interface IPending {
  intent: IBegin;
  paused: readonly string[];
  verifiedPins?: readonly IPin[];
  writes?: readonly {
    writeId: string;
    placement: string;
    revision: string | null;
  }[];
  observed?: readonly IPin[];
  rejected?: boolean;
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
export function readHostedServing(kv: IKv) {
  return kv.get<IServing>(servingKey) ?? initial;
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

/** Registration and result are committed with the same SQLite transaction as the wake fence. */
export async function hostedDeployment(props: {
  command: ICommand;
  db: IDb<typeof systemRepoDbConfig>;
  kv: IKv;
  systemId: string;
  scheduleRecovery: () => Promise<void>;
  retireProducers: () => Promise<void>;
}) {
  const { db, kv, command, systemId } = props;
  const serving = readHostedServing(kv);
  const pending = kv.get<IPending>(pendingKey);
  const snapshot = () => ({
    ...serving,
    pendingAttemptId: pending?.intent.attemptId ?? '',
    pendingOrder: pending?.intent.acceptanceOrder ?? 0,
    rejected: pending?.rejected === true,
    repairPins: pending?.observed ?? [],
    outstanding:
      pending?.intent.modules.filter(m =>
        pending.writes?.some(
          write => write.placement === hostedPlacement(m.release),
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
    return result(stored.result);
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
  if (command.action === 'inspect' || command.action === 'begin') {
    if (
      pending?.intent.attemptId === attemptId &&
      !isEqual(pending.intent, { ...command, action: 'begin' })
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    validateHostedBundleManifest(
      command.spec,
      command.modules.map(m => m.release),
    );
    const pinned = readHostedPins(kv, command.spec.hash);
    const changedOwner = serving.pins.find(old => {
      if ('agentName' in old.release) return false;
      return command.modules.some(
        m =>
          isEqual(m.release, old.release) && m.buildSha256 !== old.buildSha256,
      );
    });
    const changedSnapshot =
      pinned.length > 0 && !matchesPinnedBuilds(command.modules, pinned);
    const { retained } = Effect.runSync(readAcceptedSystemSpecs(db));
    const compatibility = Effect.runSync(
      checkSystemSpecCompatibility(command.spec, retained).pipe(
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
    if (changedOwner)
      reason = 'Cannot change the executable of an accepted owner release.';
    else if (changedSnapshot)
      reason =
        'The submitted executables differ from the accepted pins for this SystemSpec.';
    else if (Result.isFailure(compatibility)) {
      if (compatibility.failure.code !== 'system-spec-version-mismatch')
        throw compatibility.failure;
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
    if (command.action === 'inspect')
      return { status: 'inspected' as const, snapshot: snapshot() };
  }
  const transferring =
    pending !== undefined && pending.intent.attemptId !== attemptId;
  if (transferring) {
    if (
      command.action !== 'begin' ||
      acceptanceOrder <= pending.intent.acceptanceOrder ||
      pending.writes?.length ||
      pending.verifiedPins
    ) {
      throw new Error('hosted-deployment-busy');
    }
    // A newer reuse may take the guard before the old attempt changes any Worker.
    // Only its verified commit advances the serving order and supersedes the old attempt.
    const canTransfer = pending.rejected
      ? kv.get(receiptKey(pending.intent.attemptId))
      : !pending.observed?.length &&
        command.spec.hash === serving.specHash &&
        matchesPinnedBuilds(command.modules, serving.pins);
    if (!canTransfer) throw new Error('hosted-deployment-busy');
  }
  if (command.action === 'begin') {
    if (pending && !transferring) {
      return pending.rejected
        ? ({ status: 'rejected' } as const)
        : ({ status: 'ready' } as const);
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
      if ('agentName' in old.release) paused.add(addr);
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
    kv.put<IPending>(pendingKey, {
      intent: command,
      paused: [...paused],
      observed: pending?.observed ?? [],
    });
    return { status: 'ready' } as const;
  }
  if (pending?.intent.acceptanceOrder !== acceptanceOrder) {
    throw new Error('hosted-deployment-conflict');
  }
  if (command.action === 'claimWrite') {
    if (pending.verifiedPins) throw new Error('hosted-deployment-conflict');
    if (pending.rejected) return { status: 'rejected' } as const;
    if (
      !pending.intent.modules.some(m => isEqual(m.release, command.release))
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    const claim = {
      writeId: command.writeId,
      placement: hostedPlacement(command.release),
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
  if (command.action === 'rejectWrite') {
    const writes = pending.writes ?? [];
    // A sibling may already have proven this conditional request impossible via newer provider bytes.
    if (writes.some(w => w.writeId === command.writeId)) {
      kv.put<IPending>(pendingKey, {
        ...pending,
        rejected: true,
        writes: writes.filter(w => w.writeId !== command.writeId),
      });
    }
    return { status: 'ready' } as const;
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
      w => w.placement !== address || w.revision === command.revision,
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
    const actualServing = serving.pins.map(
      p =>
        pending.observed?.find(
          observed =>
            hostedPlacement(observed.release) === hostedPlacement(p.release),
        ) ?? p,
    );
    if (!sameManifest(actualServing, command.pins)) {
      throw new Error('hosted-deployment-conflict');
    }
    const restored = sameManifest(serving.pins, command.pins);
    const receipt: IReceipt = {
      status: 'complete',
      outcome: 'failed',
      deploymentId: '',
      reason: restored
        ? 'The provider rejected a release. The serving deployment was verified.'
        : 'The provider rejected a release after a partial update. A corrected deployment must reconcile the affected Workers.',
    };
    db.transaction(() => {
      if (restored) kv.delete(pendingKey);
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
    serving.specHash === pending.intent.spec.hash &&
    sameManifest(serving.pins, pins);
  if (pending.verifiedPins && !sameManifest(pending.verifiedPins, pins)) {
    throw new Error('hosted-deployment-conflict');
  }
  const prepared = reused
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
  if (prepared && !pending.verifiedPins) {
    db.transaction(tx => {
      const current = kv.get<IPending>(pendingKey);
      if (!isEqual(current, pending)) {
        throw new Error('hosted-deployment-conflict');
      }
      const previous = prepared.registration?.previous;
      if (previous) recordAgentRetirements(tx, previous, prepared.spec);
      kv.put<IPending>(pendingKey, { ...pending, verifiedPins: pins });
    });
  }
  if (prepared) {
    await props.retireProducers();
    await props.scheduleRecovery();
  }
  return db.transaction(tx => {
    const current = kv.get<IPending>(pendingKey);
    const completed = kv.get<{ order: number; result: IReceipt }>(key);
    if (completed) return result(completed.result);
    if (
      current?.intent.attemptId !== attemptId ||
      (!reused && !sameManifest(current.verifiedPins ?? [], pins))
    ) {
      throw new Error('hosted-deployment-conflict');
    }
    if (prepared) {
      // Retirement was journaled before contacting the Chains. Publish the catalog with its serving order.
      commitHostedCatalog(tx, kv, {
        ...prepared,
        registration: prepared.registration && {
          ...prepared.registration,
          previous: undefined,
        },
      });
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
    return result(receipt);
  });
}
