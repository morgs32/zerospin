import { AuthoredNameSchema } from '@zerospin/core/declaration/AuthoredNameSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import {
  hostedPlacement,
  pendingHostedCutoverKey,
} from './hostedAgentWakeGate.js';
import {
  commitHostedCatalog,
  prepareHostedCatalog,
  readHostedPins,
} from './hostedCatalog.js';
import { checkAgentSelections } from './registerSystemSpec/checkAgentSelections.js';
import { checkSystemSpecCompatibility } from './registerSystemSpec/checkSystemSpecCompatibility.js';
import { readAcceptedSystemSpecs } from './registerSystemSpec/readAcceptedSystemSpecs.js';
import { recordAgentRetirements } from './registerSystemSpec/recordAgentRetirements.js';
import { readCurrentSystemSpecHash } from './requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from './systemRepoDbConfig.js';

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
const begin = Schema.Struct({
  action: Schema.Literal('begin'),
  ...attempt,
  spec: SystemSpecSchema,
  modules: Schema.Array(moduleIntent),
});
const deploymentCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literal('read') }),
  begin,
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

function validateIntent(command: IBegin) {
  const { spec, modules } = command;
  if (hashSystemSpec(spec) !== spec.hash) {
    throw new Error('hosted-deployment-invalid');
  }
  const expected: IModule['release'][] = [];
  mapValues(spec.aggregates, (owner, aggregateName) =>
    mapValues(owner.releases, ({ version }) =>
      expected.push({ aggregateName, aggregateVersion: version }),
    ),
  );
  mapValues(spec.services, (owner, serviceName) =>
    mapValues(owner.releases, ({ version }) =>
      expected.push({ serviceName, serviceVersion: version }),
    ),
  );
  mapValues(spec.aggregateAgents, (agents, aggregateName) =>
    mapValues(agents, (selection, agentName) =>
      expected.push({ aggregateName, agentName, ...selection }),
    ),
  );
  mapValues(spec.serviceAgents, (agents, serviceName) =>
    mapValues(agents, (selection, agentName) =>
      expected.push({ serviceName, agentName, ...selection }),
    ),
  );
  const byPlacement = new Map(
    modules.map(m => [hostedPlacement(m.release), m.release]),
  );
  if (
    byPlacement.size !== modules.length ||
    expected.length !== modules.length ||
    expected.some(r => !isEqual(r, byPlacement.get(hostedPlacement(r))))
  ) {
    throw new Error('hosted-deployment-invalid');
  }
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
  if (command.action === 'read') {
    return { ...serving, pendingAttemptId: pending?.intent.attemptId ?? '' };
  }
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
  if (pending && pending.intent.attemptId !== attemptId) {
    throw new Error('hosted-deployment-busy');
  }
  if (command.action === 'begin') {
    if (pending) {
      if (!isEqual(pending.intent, command)) {
        throw new Error('hosted-deployment-conflict');
      }
      return { status: 'ready' } as const;
    }
    validateIntent(command);
    const previouslyPinned = readHostedPins(kv, command.spec.hash);
    if (
      previouslyPinned.length &&
      !sameManifest(
        command.modules,
        previouslyPinned.map(({ release, buildSha256 }) => ({
          release,
          buildSha256,
        })),
      )
    ) {
      throw new Error('hosted-deployment-pin-conflict');
    }
    const { retained } = Effect.runSync(readAcceptedSystemSpecs(db));
    Effect.runSync(checkSystemSpecCompatibility(command.spec, retained));
    Effect.runSync(
      checkAgentSelections(
        command.spec,
        retained,
        readCurrentSystemSpecHash(db),
      ),
    );
    const next = new Map(
      command.modules.map(m => [hostedPlacement(m.release), m]),
    );
    const paused = new Set<string>();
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
      else if (m) throw new Error('hosted-owner-release-pin-conflict');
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
    kv.put<IPending>(pendingKey, { intent: command, paused: [...paused] });
    return { status: 'ready' } as const;
  }
  if (pending?.intent.acceptanceOrder !== acceptanceOrder) {
    throw new Error('hosted-deployment-conflict');
  }
  if (command.action === 'abort') {
    if (pending.verifiedPins || !sameManifest(serving.pins, command.pins)) {
      throw new Error('hosted-deployment-conflict');
    }
    const receipt: IReceipt = {
      status: 'complete',
      outcome: 'failed',
      deploymentId: '',
      reason: 'Hosted deployment was restored.',
    };
    db.transaction(() => {
      kv.delete(pendingKey);
      kv.put(key, { order: acceptanceOrder, result: receipt });
    });
    return result(receipt);
  }
  const { pins } = command;
  if (
    !sameManifest(
      pending.intent.modules,
      pins.map(({ release, buildSha256 }) => ({ release, buildSha256 })),
    )
  ) {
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
