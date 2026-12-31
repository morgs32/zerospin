import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { buildCommandContinuation } from '@zerospin/core/contracts/buildCommandContinuation';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  getOwnerReleaseBindingName,
  RUN_OWNER_OPERATION_PATH,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { encodeError, makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch, type ILogRecord } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import { asc, getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest';

import { AggregateActorChain } from '../../src/AggregateActorChain/AggregateActorChain.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { admitFromAggregateNodeTx } from '../../src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts';
import { admitRecordedAggregateCommand } from '../../src/AggregateChain/admitRecordedAggregateCommand.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { compactAggregateHistory } from '../../src/AggregateChain/compactAggregateHistory.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { checkCommandSettlement } from '../../src/commandOperations/checkCommandSettlement.ts';
import {
  aggregateCommandProducer,
  serviceCommandProducer,
} from '../../src/commandOperations/recordedCommandProducer.ts';
import {
  encodeSettlementColumns,
  restoreSettlementRow,
} from '../../src/commandOperations/settlementStorage.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import * as emittingSystemSpec from '../../src/ownerOperations/getEmittingSystemSpec.ts';
import type { IOriginalDeliveryWorker } from '../../src/ownerOperations/ownerReleaseWorkerBindings.ts';
import {
  getAggregateVersionArchive,
  getAggregateVersionChain,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { WorkerTelemetryLive } from '../../src/repoServices/WorkerTelemetryLive.ts';
import { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { WorkerTelemetry } from '../../src/WorkerTelemetry/WorkerTelemetry.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { accountV1 } from './accountV1.ts';
import { confirmationV1 } from './confirmationV1.ts';
import { dispatcherV1 } from './dispatcherV1.ts';
import config, { system } from './system.ts';

type ISourceChain = ServiceChain | AggregateChain;

const registered = makeSystemSpec({ system });
const dispatcherV1Address = { serviceName: 'dispatcher', serviceVersion: 1 };
const accountV1Address = { aggregateName: 'account', aggregateVersion: 1 };

beforeEach(async () => {
  const repo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await repo.registerSystemSpec({ spec: registered })).result._tag,
  ).toBe('Success');
  expect((await repo.initialize()).result._tag).toBe('Success');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

async function openAccount(id: string) {
  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/${id}/account`,
  );
  await chain.awaitStartup();
  return chain;
}

function serviceChain(name: string) {
  return env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/${name}`);
}

function serviceIndex({ db, schema }: ServiceChain) {
  return db.select().from(schema.admissionPosition).get()?.lastIndex ?? 0;
}

function aggregateIndex({ db, schema }: AggregateChain) {
  return (
    db.select().from(schema.commandProgress).get()?.admittedThroughIndex ?? 0
  );
}

function readAdmission({ db, schema }: AggregateChain) {
  return {
    progress: db.select().from(schema.commandProgress).get(),
    commands: db.select().from(schema.commands).all(),
    nodes: db.select().from(schema.nodeProducers).all(),
    agents: db.select().from(schema.agentNodeProducers).all(),
    recorded: db.select().from(schema.recordedCommandCheckpoints).all(),
  };
}

function readCommands(chain: ISourceChain) {
  return chain.db.select().from(chain.schema.commands).all();
}

function readOperations(chain: ISourceChain) {
  const table = chain.schema.commandOperationOutbox;
  return chain.db
    .select()
    .from(table)
    .orderBy(
      asc('serviceIndex' in table ? table.serviceIndex : table.aggregateIndex),
      asc(table.operationIndex),
    )
    .all();
}

function captureAdmissionRefusals() {
  const refusals: ILogRecord[] = [];
  const telemetry = Effect.runSync(
    WorkerTelemetry.pipe(Effect.provide(WorkerTelemetryLive)),
  );
  vi.spyOn(telemetry, 'emit').mockImplementation(({ batch }) => {
    refusals.push(
      ...batch.logs.filter(
        log => log.message === 'command-operation-admission-refused',
      ),
    );
    return Effect.succeed(null);
  });
  return refusals;
}

const binding = {
  nodeId: 'node_reader',
  aggregateVersion: 1,
  sessionName: 'reader',
  actorName: 'viewer',
  actorVersion: 1,
  claims: {
    aggregateId: 'acc_reader',
    identity: { userId: 'one' },
    claims: {},
    identityBindings: {},
    projection: {},
  },
};
const receive = {
  commandName: 'receiveCommand',
  contractVersion: 1,
  payload: '{}',
  aggregateId: binding.claims.aggregateId,
  aggregateName: 'account',
  aggregateVersion: 1,
};
const push = {
  ...receive,
  ...binding,
  sessionId: 'sesn_writer',
  sessionIndex: 1,
  pushIndex: 1,
} as const;

it('retains the same keyed command and extension declarations across both portable specs', () => {
  const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
    JSON.parse(JSON.stringify(registered)),
  );
  const aggregate = Schema.decodeUnknownSync(ReleaseSpecSchema)(
    makeReleaseSpec(accountV1),
  );
  const service = Schema.decodeUnknownSync(ReleaseSpecSchema)(
    makeReleaseSpec(dispatcherV1),
  );
  if (!('service' in service)) expect.fail('Expected a Service release');
  const account = spec.aggregates.account!;
  const dispatcher = spec.services.dispatcher!;
  expect(
    account.contractVersions.dispatchWithContinuation![1]!.commandOperations,
  ).toEqual(
    aggregate.contracts.dispatchWithContinuation![1]!.commandOperations,
  );
  expect(
    dispatcher.contractVersions.dispatchWithContinuation![1]!.commandOperations,
  ).toEqual(service.contracts.dispatchWithContinuation![1]!.commandOperations);
  expect(dispatcher.releases[1]!.extensions).toEqual(
    service.service.extensions,
  );
  expect(
    dispatcher.releases[1]!.extensions?.dispatchWithContinuation
      ?.commandOperations,
  ).toMatchObject({
    reserveWithOffset: {
      operationName: 'command',
      destinationName: 'reservations',
      destinationVersion: 2,
      contractName: 'confirmReservation',
      contractVersion: 1,
      continuation: { commandName: 'completeExtendedReservation', version: 1 },
    },
  });
  expect(account.releases[2]!.contracts).not.toHaveProperty(
    'dispatchWithContinuation',
  );
});

it.each([
  {
    declaration: 'contract',
    operations: (spec: typeof registered) =>
      spec.aggregates.account!.contractVersions.dispatchWithContinuation![1]!
        .commandOperations,
    key: 'reserve',
  },
  {
    declaration: 'extension',
    operations: (spec: typeof registered) =>
      spec.services.dispatcher!.releases[1]!.extensions!
        .dispatchWithContinuation!.commandOperations,
    key: 'reserveWithOffset',
  },
])(
  'rejects a same-version $declaration key change before catalog writes',
  async ({ operations, key }) => {
    const repo = env.SYSTEM_REPO.getByName('system');
    const candidate = { ...structuredClone(registered) };
    const bindings = operations(candidate);
    Reflect.set(bindings, 'renamed', bindings[key]);
    Reflect.deleteProperty(bindings, key);
    candidate.hash = hashSystemSpec(candidate);
    expect((await repo.preflightDeployment(candidate)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
    expect(await repo.hasAcceptedSystemSpec(candidate.hash)).toBe(false);
    expect(
      (await repo.getExecutableOwnerSpec(accountV1Address)).result,
    ).toEqual({
      _tag: 'Success',
      success: registered,
    });
  },
);

it('rejects a registered operation without the exact trusted release grant', () => {
  const spec = structuredClone(registered);
  const grants = spec.services.reservations!.releases[2]!.trustedContracts;
  expect(Reflect.deleteProperty(grants, 'confirmReservation')).toBe(true);
  expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
    'exact trusted destination contract',
  );
});

it('keeps Actor and trusted direct Aggregate grants distinct with fresh IDs and no producer', async () => {
  const chain = await openAccount(receive.aggregateId);
  const command = {
    ...receive,
    origin: 'direct',
    actorName: 'viewer',
    actorVersion: 1,
    claims: { identity: { userId: 'one' }, claims: {} },
  } as const;
  const trusted = { ...receive, origin: 'direct' } as const;
  const before = await runInDurableObject(chain, readAdmission);
  for (const evidence of [
    { actorName: command.actorName, actorVersion: command.actorVersion },
    { claims: command.claims },
    { kind: 'system' },
  ]) {
    const refused = await chain.admitDirectCommand({
      command: { ...trusted, ...evidence },
    });
    expect(refused.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-command-input-invalid' },
    });
  }
  expect(await runInDurableObject(chain, readAdmission)).toEqual(before);

  const ids = new Set<string>();
  for (const aggregateIndex of [1, 2]) {
    const { result } = await chain.admitDirectCommand({ command });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    const { id } = result.success;
    ids.add(id);
    expect(
      (await chain.getAggregateCommand({ aggregateIndex })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { ...command, id, aggregateIndex },
    });
  }
  expect(ids.size).toBe(2);

  const admission = await chain.admitDirectCommand({ command: trusted });
  if (admission.result._tag === 'Failure') {
    expect.fail(admission.result.failure.message);
  }
  const trustedId = admission.result.success.id;
  expect(ids.has(trustedId)).toBe(false);
  const retained = await chain.getAggregateCommand({ aggregateIndex: 3 });
  if (retained.result._tag === 'Failure') {
    expect.fail(retained.result.failure.message);
  }
  expect(retained.result.success).toMatchObject({
    ...trusted,
    id: trustedId,
    aggregateIndex: 3,
  });
  for (const field of ['kind', 'actorName', 'actorVersion', 'claims']) {
    expect(retained.result.success).not.toHaveProperty(field);
  }
  expect((await runInDurableObject(chain, readAdmission)).nodes).toEqual([]);
});

it('retries a private position after eviction while another identity advances', async () => {
  const source = await openAccount(receive.aggregateId);
  const append = AggregateActorChain.prototype.appendOriginalCommand;
  const attempted: number[] = [];
  const lost: Parameters<typeof append>[0][] = [];
  const destination = Effect.runSync(
    AggregateActorChain.getRepo({
      key: {
        systemId: getInstanceSystemId(),
        aggregateName: receive.aggregateName,
        aggregateId: receive.aggregateId,
        actorName: 'viewer',
        identity: { userId: 'one' },
      },
    }),
  );
  const dropReply = Promise.withResolvers<void>();
  let dropped = false;
  let loseReply = true;
  vi.spyOn(
    AggregateActorChain.prototype,
    'appendOriginalCommand',
  ).mockImplementation(async function (this: AggregateActorChain, input) {
    const reply = await append.call(this, input);
    const { aggregateIndex } = input.command;
    if (this.key.identity.userId === 'one') attempted.push(aggregateIndex);
    if (aggregateIndex === 4) lost.push(input);
    if (loseReply && aggregateIndex === 4 && reply.result._tag === 'Success') {
      await dropReply.promise;
      dropped = true;
      throw new Error('Lost append reply');
    }
    return reply;
  });
  const pending = () =>
    runInDurableObject(source, ({ db, schema }) =>
      db
        .select({ index: schema.actorCommandOutbox.sourceIndex })
        .from(schema.actorCommandOutbox)
        .orderBy(schema.actorCommandOutbox.sourceIndex)
        .all(),
    );
  try {
    for (const [through, users] of [
      [4, ['one', 'two', 'two', 'one']],
      [7, ['two', 'two', 'one']],
    ] as const) {
      for (const userId of users) {
        const admission = await source.admitDirectCommand({
          command: {
            ...receive,
            origin: 'direct',
            actorName: 'viewer',
            actorVersion: 1,
            claims: { identity: { userId }, claims: {} },
          },
        });
        expect(admission.result._tag).toBe('Success');
      }
      expect((await source.executeCommandsThrough(through)).result._tag).toBe(
        'Success',
      );
      // Admit positions 5–7 only after 4 has committed and its reply is held.
      if (through === 4) await expect.poll(() => lost.length).toBe(1);
    }
    await expect.poll(pending).toEqual([{ index: 4 }, { index: 7 }]);
    expect(dropped).toBe(false);
    expect(attempted).toEqual([1, 4]);
  } finally {
    await runInDurableObject(destination, () => dropReply.resolve());
  }
  await expect.poll(() => dropped).toBe(true);
  await evictDurableObject(source);
  loseReply = false;
  await runDurableObjectAlarm(source);
  await expect.poll(pending).toEqual([]);
  expect(attempted.slice(-2)).toEqual([4, 7]);
  expect(lost.length).toBeGreaterThanOrEqual(2);
  for (const retry of lost.slice(1)) expect(retry).toEqual(lost[0]);

  for (const [actor, aggregateId, indices] of [
    [accountV1.actors.viewer, receive.aggregateId, [7, 4, 1]],
    [accountV1.actors.viewer, 'acc_other', []],
    [accountV1.actors.failure, receive.aggregateId, []],
  ] as const) {
    const selection = {
      ...accountV1Address,
      actorName: actor.name,
      actorVersion: actor.version,
    };
    const api = new AggregateApi({ ...selection, systemName: system.name });
    const access = await api.authenticate({
      aggregateId,
      credentials: { userId: 'one' },
    });
    const session = await access.openSession({
      sessionName: 'reader',
      aggregateSessionLock: makeAggregateSessionLock({
        ...selection,
        sessionName: 'reader',
        identity: actor.authentication.identity,
        claimsSchema: actor.claimsSchema,
        models: {},
        modelNames: [],
        contracts: actor.contracts,
      }),
    });
    const { result } = await session.getCommandHistory({
      args: [{ limit: 50 }],
      traceContext: null,
    });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    expect(result.success).toMatchObject({
      hasOlder: false,
      commands: indices.map((aggregateIndex, index) => ({
        aggregateIndex,
        actorCommandIndex: 3 - index,
        sessionId: null,
        sessionIndex: null,
        outcome: { phase: 'execution', _tag: 'Success' },
      })),
    });
    for (const command of result.success.commands) {
      expect(command).not.toHaveProperty('claims');
      expect(command).not.toHaveProperty('identity');
      expect(command).not.toHaveProperty('pushIndex');
      expect(command).not.toHaveProperty('nodeId');
    }
  }
}, 20000);

it('refuses origin supplied by a recorded destination caller before advancing the source', async () => {
  const chain = await openAccount(receive.aggregateId);
  const before = await runInDurableObject(chain, readAdmission);
  const command = { ...receive, origin: 'direct' };
  const response = await chain.admitFromServiceChain({
    source: { systemId: getInstanceSystemId(), serviceName: 'dispatcher' },
    position: { sourceIndex: 1, operationIndex: 0 },
    command,
  });
  expect(response.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-producer-binding-invalid' },
  });
  expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
});

it('rejects credentials before writing a Node registration', async () => {
  const chain = await openAccount(receive.aggregateId);
  const before = await runInDurableObject(chain, readAdmission);
  const claims = { ...binding.claims, credentials: 'forbidden' };
  const reply = await chain.registerNode({
    ...binding,
    claims,
    create: true,
  });
  expect(reply.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-node-registration-invalid' },
  });
  expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
});

it('requires a registered Node before the first local push', async () => {
  const chain = await openAccount(receive.aggregateId);
  const invalid = await chain.registerNode({
    ...binding,
    nodeId: '',
    create: true,
  });
  expect(invalid.result).toMatchObject({
    failure: { code: 'aggregate-node-registration-invalid' },
  });
  expect(
    (await chain.registerNode({ ...binding, create: false })).result,
  ).toEqual({ _tag: 'Success', success: false });
  expect((await runInDurableObject(chain, readAdmission)).nodes).toEqual([]);
  for (const create of [true, true, false]) {
    expect((await chain.registerNode({ ...binding, create })).result).toEqual({
      _tag: 'Success',
      success: true,
    });
  }
  await runInDurableObject(chain, async instance => {
    const { db, key } = instance;
    const before = readAdmission(instance);
    expect(
      before.nodes.map(row => ({ ...row, claims: JSON.parse(row.claims) })),
    ).toEqual([{ ...binding, lastPushIndex: 0, lastCommandId: null }]);
    const previous = env.ZEROSPIN_LOCAL_DEVELOPMENT;
    env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
    try {
      const stale = { ...push, nodeId: 'node_stale' };
      const missing = await config.managedRuntime.runPromise(
        admitFromAggregateNodeTx(db, {
          key,
          entries: [{ command: stale, registered }],
        }).pipe(Effect.exit),
      );
      expect(Exit.findError(missing)).toMatchObject({
        success: { code: 'node-producer-not-registered' },
      });
      expect(readAdmission(instance)).toEqual(before);
      const admitted = await config.managedRuntime.runPromise(
        admitFromAggregateNodeTx(db, {
          key,
          entries: [{ command: push, registered }],
        }),
      );
      expect(admitted).toEqual([
        { _tag: 'Admitted', id: expect.stringMatching(/^cmd_account_/) },
      ]);
    } finally {
      if (previous === undefined) delete env.ZEROSPIN_LOCAL_DEVELOPMENT;
      else env.ZEROSPIN_LOCAL_DEVELOPMENT = previous;
    }
  });
});

it.each([
  { field: 'aggregateVersion', changed: { aggregateVersion: 2 } },
  { field: 'actorName', changed: { actorName: 'failure' } },
  { field: 'unknown actor', changed: { actorName: 'other' } },
  { field: 'actorVersion', changed: { actorVersion: 2 } },
  { field: 'sessionName', changed: { sessionName: 'other' } },
  {
    field: 'claims',
    changed: { claims: { ...binding.claims, identity: { userId: 'two' } } },
  },
])(
  'rejects a changed $field on registration and the first push',
  async ({ changed }) => {
    const chain = await openAccount(receive.aggregateId);
    expect(
      (await chain.registerNode({ ...binding, create: true })).result,
    ).toEqual({ _tag: 'Success', success: true });
    const before = await runInDurableObject(chain, readAdmission);
    const refusal = {
      _tag: 'Failure',
      failure: { code: 'node-admission-identity-mismatch' },
    };
    const registration = await chain.registerNode({
      ...binding,
      ...changed,
      create: false,
    });
    expect(registration.result).toMatchObject(refusal);
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
    const result = await chain.admitFromAggregateNode({
      commands: [{ ...push, ...changed }],
    });
    expect(result.result).toMatchObject(refusal);
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  },
);

it('checks the addressed Aggregate result even without a continuation', async () => {
  const chain = await openAccount('acc_self');
  const execute = AggregateChain.prototype.executeCommand;
  let invalid = true;
  let assignment: string | undefined;
  vi.spyOn(AggregateChain.prototype, 'executeCommand').mockImplementation(
    async function (this: AggregateChain, position) {
      const reply = await execute.call(this, position);
      if (
        !invalid ||
        position.aggregateIndex !== 2 ||
        reply.result._tag !== 'Success'
      ) {
        return reply;
      }
      const original = reply.result.success;
      assignment = original.id;
      return {
        ...reply,
        result: {
          _tag: 'Success',
          success: {
            ...original,
            outcome: {
              _tag: 'Success',
              success: 7,
              finalizedAt: original.outcome.finalizedAt,
            },
          },
        },
      };
    },
  );
  const submission = await chain.admitDirectCommand({
    command: {
      commandName: 'dispatchWork',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_self',
        expiresAt: 60000,
        aggregateId: 'acc_self',
      }),
      origin: 'direct',
      ...accountV1Address,
      aggregateId: 'acc_self',
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(() => assignment).toBeDefined();
  await evictDurableObject(chain);
  expect(await runInDurableObject(chain, readOperations)).toContainEqual(
    expect.objectContaining({
      aggregateIndex: 1,
      operationIndex: 1,
      ...encodeSettlementColumns(null),
    }),
  );
  invalid = false;
  await evictDurableObject(chain);
  await runDurableObjectAlarm(chain);
  await expect
    .poll(() => runInDurableObject(chain, readOperations))
    .toEqual([]);
  expect(await runInDurableObject(chain, aggregateIndex)).toBe(2);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
  expect(
    (await chain.executeCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'receiveCommand',
      aggregateVersion: 2,
      id: assignment,
      outcome: { _tag: 'Success', success: null },
      operations: [
        {
          operationName: 'create',
          modelName: 'receivedCommand',
          resourceId: `rcv_${assignment}`,
        },
      ],
    },
  });
}, 20_000);

it.each([
  {
    scenario: 'extension operation success',
    expiresAt: 60_000,
    expected: 'Success',
    commandName: 'completeExtendedReservation',
    declaration: { extension: true, operationKey: 'reserveWithOffset' },
    localExpiry: 60_001,
  },
  {
    scenario: 'ordinary operation failure',
    expiresAt: -2,
    expected: 'Failure',
    commandName: 'completeReservation',
    declaration: { operationKey: 'reserve' },
    localExpiry: 0,
  },
])(
  'admits one Service continuation after $scenario',
  async ({ expiresAt, expected, commandName, declaration, localExpiry }) => {
    const source = serviceChain('dispatcher');
    const destination = serviceChain('reservations');
    const execute = ServiceChain.prototype.executeCommand;
    let held = true;
    const observed: number[] = [];
    vi.spyOn(ServiceChain.prototype, 'executeCommand').mockImplementation(
      async function (this: ServiceChain, position) {
        if (this.key.serviceName === 'reservations') {
          if (held) throw new Error('Destination reply unavailable');
          observed.push(position.serviceIndex);
        }
        return execute.call(this, position);
      },
    );
    const publish = vi.spyOn(
      ServiceActorChain.prototype,
      'appendOriginalCommand',
    );
    const reservationId = 'rsv_continuation';
    const submission = await source.admitDirectCommand({
      command: {
        commandName: 'dispatchWithContinuation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId, expiresAt }),
        origin: 'direct',
        ...dispatcherV1Address,
      },
    });
    expect(submission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() => runInDurableObject(destination, serviceIndex))
      .toBe(1);
    await expect
      .poll(async () => {
        await runDurableObjectAlarm(source);
        return runInDurableObject(source, serviceIndex);
      })
      .toBe(1);

    // Fail after child insertion to verify that the entire admission rolls back.
    await runInDurableObject(source, ({ db }) => {
      db.run(
        sql`CREATE TRIGGER fixture_command_continuation BEFORE DELETE ON commandOperationOutbox BEGIN SELECT RAISE(ABORT, 'fixture-command-continuation'); END`,
      );
    });
    held = false;
    await runDurableObjectAlarm(source);
    expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() => runInDurableObject(source, readOperations), { timeout: 3000 })
      .toMatchObject([
        {
          admissionRefused: 0,
          disposition: expected,
          result: expect.any(String),
          finalizedAt: expect.any(Number),
        },
      ]);
    const [retained] = await runInDurableObject(source, readOperations);
    if (!retained) expect.fail('Missing operation');
    const { destinationOutcome: recorded } = Effect.runSync(
      restoreSettlementRow(retained),
    );
    const destinationHistory = await Effect.runPromise(
      getServiceVersionChain({
        key: {
          systemId: getInstanceSystemId(),
          serviceName: 'reservations',
          serviceVersion: 2,
        },
      }),
    );
    expect(recorded).toMatchObject(
      expected === 'Success'
        ? { _tag: 'Success', success: '60000' }
        : { _tag: 'Failure', failure: { code: 'reservation-confirm-refused' } },
    );
    await expect
      .poll(
        async () =>
          (await destinationHistory.getEvaluatedCommand({ serviceIndex: 1 }))
            .result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          outcome: recorded,
          origin: 'operation',
          serviceIndex: 1,
        },
      });
    expect(await runInDurableObject(source, serviceIndex)).toBe(1);
    const frozen = Schema.decodeUnknownSync(
      Schema.fromJsonString(RecordedCommandSchema),
    )(retained.command);
    expect(frozen.continuation).toEqual({
      ownerVersion: 1,
      declaration: { commandName: 'dispatchWithContinuation', ...declaration },
    });
    expect(JSON.parse(frozen.command.payload)).toEqual({
      reservationId,
      expiresAt,
    });
    await runInDurableObject(source, ({ db }) => {
      db.run(sql`DROP TRIGGER fixture_command_continuation`);
    });
    await evictDurableObject(source);
    await runDurableObjectAlarm(source);
    await expect.poll(() => runInDurableObject(source, serviceIndex)).toBe(2);
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    const continuation = (await source.getServiceCommand({ serviceIndex: 2 }))
      .result;
    expect(continuation).toMatchObject({
      _tag: 'Success',
      success: {
        id: expect.stringMatching(/^cmd_dispatcher_/u),
        origin: 'continuation',
        sourceIndex: 1,
        serviceIndex: 2,
        operationIndex: 0,
        declaration: {
          commandName: 'dispatchWithContinuation',
          ...declaration,
        },
        commandName,
        contractVersion: 1,
        serviceVersion: 1,
        outcome: {
          _tag: 'Success',
          success: null,
          finalizedAt: expect.any(Date),
        },
      },
    });
    // None of these three commands is published to an authenticated Actor’s history.
    expect(publish).not.toHaveBeenCalled();
    for (const owner of [source, destination]) {
      expect(
        await runInDurableObject(owner, ({ db, schema }) =>
          db.select().from(schema.actorCommandOutbox).all(),
        ),
      ).toEqual([]);
    }
    if (continuation._tag !== 'Success' || continuation.success === null) {
      throw new Error('Admitted continuation missing');
    }
    const commandId = continuation.success.id;
    expect(commandId).not.toBe(retained.parentCommandId);
    expect(continuation.success).not.toHaveProperty('parentCommandId');
    assert(continuation.success.origin === 'continuation');
    expect(JSON.parse(continuation.success.payload!)).toEqual({
      payload: { reservationId, expiresAt },
      outcome: JSON.parse(JSON.stringify(recorded)),
    });
    expect(continuation.success).not.toHaveProperty('claims');
    expect(continuation.success).not.toHaveProperty('actorAccess');
    const key = { systemId: getInstanceSystemId(), ...dispatcherV1Address };
    const history = await Effect.runPromise(getServiceVersionChain({ key }));
    await expect
      .poll(
        async () =>
          (await history.getEvaluatedCommand({ serviceIndex: 2 })).result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          id: commandId,
          sourceIndex: 1,
          operationIndex: 0,
          serviceIndex: 2,
          operations: [
            {
              operationName: 'create',
              resourceId: `cnf_${reservationId}`,
              modelName: 'confirmation',
              body: JSON.stringify({
                attributes: { expiresAt: localExpiry, commandId },
              }),
            },
          ],
        },
      });
    const repo = await Effect.runPromise(getServiceVersionRepo({ key }));
    expect(
      await repo.getRepoTableRows({
        tableName: getTableName(confirmationV1.drizzleSchema),
      }),
    ).toMatchObject({
      result: {
        success: {
          rows: [
            { id: `cnf_${reservationId}`, expiresAt: localExpiry, commandId },
          ],
        },
      },
    });
    expect(
      (await destination.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { id: expect.stringMatching(/^cmd_reservations_/u) },
    });
    await runInDurableObject(source, instance => instance.onAlarm());
    expect(observed).toEqual([1]);
    expect(await runInDurableObject(source, serviceIndex)).toBe(2);
    expect(await runInDurableObject(source, readOperations)).toEqual([]);
    expect(await runInDurableObject(destination, serviceIndex)).toBe(1);
  },
  20_000,
);

const reservationsV2Address = {
  serviceName: 'reservations',
  serviceVersion: 2,
};

function useReceiverWithoutReservationGrants() {
  // The emitting declaration grants the operation at composition. Supply an
  // independent receiver declaration so ServiceChain can make its own decision.
  const reservations = registered.services.reservations!;
  const receiver = {
    ...registered,
    aggregates: {},
    services: {
      reservations: {
        ...reservations,
        releases: { 2: { ...reservations.releases[2]!, trustedContracts: {} } },
      },
    },
  };
  const receiverSpec = Schema.decodeUnknownSync(SystemSpecSchema)({
    ...receiver,
    hash: hashSystemSpec(receiver),
  });
  const readSpec = emittingSystemSpec.getEmittingSystemSpec;
  vi.spyOn(emittingSystemSpec, 'getEmittingSystemSpec').mockImplementation(
    release =>
      'serviceName' in release &&
      release.serviceName === reservationsV2Address.serviceName &&
      release.serviceVersion === reservationsV2Address.serviceVersion
        ? Effect.succeed(receiverSpec)
        : readSpec(release),
  );
}

async function expectReservationsUnchanged(systemId: string) {
  const destination = serviceChain(reservationsV2Address.serviceName);
  expect(
    (await destination.getServiceCommand({ serviceIndex: 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(
    await runInDurableObject(destination, chain => ({
      serviceIndex: serviceIndex(chain),
      commands: readCommands(chain),
      checkpoints: chain.db
        .select()
        .from(chain.schema.recordedCommandCheckpoints)
        .all(),
    })),
  ).toEqual({ serviceIndex: 0, commands: [], checkpoints: [] });
  const receiver = await Effect.runPromise(
    getServiceVersionRepo({ key: { systemId, ...reservationsV2Address } }),
  );
  expect(
    (
      await receiver.getRepoTableRows({
        tableName: getTableName(reservationV1.drizzleSchema),
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { rows: [] } });
}

it('settles a hosted receiver admission refusal with one private Aggregate continuation', async () => {
  useReceiverWithoutReservationGrants();
  const admission = vi.spyOn(ServiceChain.prototype, 'admitFromAggregateChain');
  const actorHistory = vi.spyOn(
    AggregateActorChain.prototype,
    'appendOriginalCommand',
  );
  const systemId = getInstanceSystemId();
  const address = { ...accountV1Address, aggregateId: 'acc_refusal_source' };
  const reservationId = 'rsv_hosted_refusal';
  const source = await openAccount(address.aggregateId);
  const command = {
    ...address,
    contractVersion: 1,
    origin: 'direct',
  } as const;
  const hold = await source.admitDirectCommand({
    command: {
      ...command,
      commandName: 'holdReservation',
      payload: JSON.stringify({ reservationId }),
    },
  });
  expect(hold.result._tag).toBe('Success');
  const dispatch = await source.admitDirectCommand({
    command: {
      ...command,
      commandName: 'dispatchWithContinuation',
      payload: JSON.stringify({ reservationId }),
    },
  });
  expect(dispatch.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await expect
    .poll(() => runInDurableObject(source, aggregateIndex), { timeout: 5000 })
    .toBe(3);

  const position = { sourceIndex: 2, operationIndex: 0 };
  const payload = { reservationId, expiresAt: 60_000 };
  expect(admission).toHaveBeenCalledTimes(1);
  expect((await admission.mock.results[0]!.value).result).toEqual({
    _tag: 'Success',
    success: {
      _tag: 'AdmissionRefused',
      diagnostic: 'command-admission-grant-invalid',
      destination: { systemId, serviceName: reservationsV2Address.serviceName },
      source: aggregateCommandProducer.address({ systemId, ...address }),
      position,
      command: {
        ...reservationsV2Address,
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify(payload),
      },
    },
  });
  await expectReservationsUnchanged(systemId);

  const { result: child } = await source.executeCommand({ aggregateIndex: 3 });
  if (child._tag !== 'Success') expect.fail(child.failure.message);
  expect(child.success).toMatchObject({
    aggregateIndex: 3,
    origin: 'continuation',
    ...position,
    declaration: {
      commandName: 'dispatchWithContinuation',
      operationKey: 'reserve',
    },
    commandName: 'completeAggregateReservation',
    contractVersion: 1,
    outcome: { _tag: 'Success', success: null },
    operations: [
      {
        operationName: 'update',
        modelName: 'reservation',
        resourceId: reservationId,
      },
    ],
  });
  assert(child.success.origin === 'continuation');
  expect(JSON.parse(child.success.payload!)).toEqual({
    payload,
    outcome: { _tag: 'AdmissionRefused' },
  });
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({ key: { systemId, ...address } }),
  );
  expect(
    (
      await repo.getRepoTableRows({
        tableName: getTableName(reservationV1.drizzleSchema),
      })
    ).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [{ id: reservationId, expiresAt: 0 }] },
  });
  expect(
    await runInDurableObject(source, chain => ({
      aggregateIndex: aggregateIndex(chain),
      pendingDeliveries: readOperations(chain),
      pendingActorCommands: chain.db
        .select()
        .from(chain.schema.actorCommandOutbox)
        .all(),
    })),
  ).toEqual({
    aggregateIndex: 3,
    pendingDeliveries: [],
    pendingActorCommands: [],
  });
  expect(actorHistory).not.toHaveBeenCalled();
}, 20_000);

it('settles a hosted receiver admission refusal with one private Service continuation', async () => {
  useReceiverWithoutReservationGrants();
  const admission = vi.spyOn(ServiceChain.prototype, 'admitFromServiceChain');
  const actorHistory = vi.spyOn(
    ServiceActorChain.prototype,
    'appendOriginalCommand',
  );
  const systemId = getInstanceSystemId();
  const source = serviceChain(dispatcherV1Address.serviceName);
  const reservationId = 'rsv_hosted_refusal';
  const payload = { reservationId, expiresAt: -7 };
  const dispatch = await source.admitDirectCommand({
    command: {
      ...dispatcherV1Address,
      commandName: 'dispatchWithContinuation',
      contractVersion: 1,
      origin: 'direct',
      payload: JSON.stringify(payload),
    },
  });
  expect(dispatch.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() => runInDurableObject(source, serviceIndex), { timeout: 5000 })
    .toBe(2);

  const position = { sourceIndex: 1, operationIndex: 0 };
  expect(admission).toHaveBeenCalledTimes(1);
  expect((await admission.mock.results[0]!.value).result).toEqual({
    _tag: 'Success',
    success: {
      _tag: 'AdmissionRefused',
      diagnostic: 'command-admission-grant-invalid',
      destination: { systemId, serviceName: reservationsV2Address.serviceName },
      source: serviceCommandProducer.address({
        systemId,
        ...dispatcherV1Address,
      }),
      position,
      command: {
        ...reservationsV2Address,
        commandName: 'confirmReservation',
        contractVersion: 1,
        payload: JSON.stringify(payload),
      },
    },
  });
  await expectReservationsUnchanged(systemId);

  const { result: child } = await source.executeCommand({ serviceIndex: 2 });
  if (child._tag !== 'Success') expect.fail(child.failure.message);
  const confirmationId = `cnf_${reservationId}`;
  expect(child.success).toMatchObject({
    serviceIndex: 2,
    origin: 'continuation',
    ...position,
    declaration: {
      commandName: 'dispatchWithContinuation',
      operationKey: 'reserve',
    },
    commandName: 'completeReservation',
    contractVersion: 1,
    outcome: { _tag: 'Success', success: null },
    operations: [
      {
        operationName: 'create',
        modelName: 'confirmation',
        resourceId: confirmationId,
      },
    ],
  });
  assert(child.success.origin === 'continuation');
  expect(JSON.parse(child.success.payload!)).toEqual({
    payload,
    outcome: { _tag: 'AdmissionRefused' },
  });
  const repo = await Effect.runPromise(
    getServiceVersionRepo({
      key: { systemId, ...dispatcherV1Address },
    }),
  );
  expect(
    (
      await repo.getRepoTableRows({
        tableName: getTableName(confirmationV1.drizzleSchema),
      })
    ).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      rows: [{ id: confirmationId, expiresAt: 0, commandId: child.success.id }],
    },
  });
  expect(
    await runInDurableObject(source, chain => ({
      serviceIndex: serviceIndex(chain),
      pendingDeliveries: readOperations(chain),
      pendingActorCommands: chain.db
        .select()
        .from(chain.schema.actorCommandOutbox)
        .all(),
    })),
  ).toEqual({
    serviceIndex: 2,
    pendingDeliveries: [],
    pendingActorCommands: [],
  });
  expect(actorHistory).not.toHaveBeenCalled();
}, 20_000);

it.each(['completeReservation', 'completeExtendedReservation'])(
  'forbids direct invocation of $commandName with valid input',
  async commandName => {
    const source = serviceChain('dispatcher');
    const forbidden = await source.admitDirectCommand({
      command: {
        commandName,
        contractVersion: 1,
        origin: 'direct',
        ...dispatcherV1Address,
        payload: JSON.stringify({
          payload: { reservationId: 'rsv_forbidden', expiresAt: 10 },
          outcome: {
            _tag: 'Success',
            success: '10',
            finalizedAt: new Date(1000),
          },
        }),
      },
    });
    expect(forbidden.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'command-admission-grant-invalid' },
    });
    expect(await runInDurableObject(source, serviceIndex)).toBe(0);
  },
);

it.each([
  { commandName: 'dispatchWork', operationKey: 'reserve' },
  { commandName: 'dispatchWithContinuation', operationKey: 'receiveCommand' },
  {
    commandName: 'dispatchWithContinuation',
    operationKey: 'reserve',
    extension: true as const,
  },
])(
  'rejects a forged declaration $commandName.$operationKey',
  async declaration => {
    const result = await Effect.runPromise(
      Effect.result(
        buildCommandContinuation(dispatcherV1, {
          recorded: {
            type: 'service',
            command: {
              serviceName: 'reservations',
              serviceVersion: 2,
              commandName: 'confirmReservation',
              contractVersion: 1,
              payload: JSON.stringify({
                reservationId: 'rsv_forged',
                expiresAt: 10,
              }),
            },
            continuation: { ownerVersion: 1, declaration },
          },
          outcome: { _tag: 'AdmissionRefused' },
        }),
      ),
    );
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'command-continuation-unregistered' },
    });
  },
);

it.each([
  { scenario: 'through the hosted owner route', buildId: undefined },
  {
    scenario: 'without substituting a missing Service build',
    buildId: 'missing-build',
  },
])('checks the source settlement $scenario', async ({ buildId }) => {
  const binding = getOwnerReleaseBindingName(dispatcherV1Address);
  const owner = env[binding]!;
  const forward = vi.fn((request: Request) => owner.fetch(request));
  const position = 7;
  const routing = {
    ...env,
    SERVICE_VERSION_REPO: undefined,
    [binding]: undefined,
  };
  Reflect.set(routing, 'ZEROSPIN_HOSTED_INSTANCE_ROUTING', { fetch: forward });
  const getServiceExecutionBuild = vi.fn(async () => ({
    result: { _tag: 'Success', success: buildId },
    telemetry: emptyTelemetryBatch(),
  }));
  if (buildId !== undefined) {
    Reflect.set(routing, 'ZEROSPIN_HOSTED_SERVICE_BUILDS', true);
    const catalog = env.SYSTEM_REPO;
    Reflect.set(routing, 'SYSTEM_REPO', {
      idFromName: (name: string) => catalog.idFromName(name),
      getByName: () => ({ getServiceExecutionBuild }),
    });
  }
  const payload = { reservationId: 'rsv_pinned', expiresAt: 0 };
  const outcome = { _tag: 'AdmissionRefused' } as const;
  const reply = await withEnv(routing, () =>
    Effect.runPromise(
      Effect.result(
        checkCommandSettlement(
          dispatcherV1Address,
          {
            recorded: {
              type: 'service',
              command: {
                serviceName: 'reservations',
                serviceVersion: 2,
                commandName: 'confirmReservation',
                contractVersion: 1,
                payload: JSON.stringify(payload),
              },
              continuation: {
                ownerVersion: 1,
                declaration: {
                  commandName: 'dispatchWithContinuation',
                  operationKey: 'reserve',
                },
              },
            },
            outcome,
          },
          position,
        ),
      ),
    ),
  );
  const [call] = forward.mock.calls;
  expect(forward).toHaveBeenCalledTimes(1);
  const [request] = call!;
  expect(request.method).toBe('POST');
  expect(new URL(request.url).pathname).toBe(RUN_OWNER_OPERATION_PATH);
  expect(request.headers.get('x-zerospin-owner-release')).toBe(
    JSON.stringify(dispatcherV1Address),
  );
  expect(request.headers.get('x-zerospin-execution-build')).toBe(
    buildId ?? null,
  );
  if (buildId !== undefined) {
    expect(getServiceExecutionBuild).toHaveBeenCalledOnce();
    expect(getServiceExecutionBuild).toHaveBeenCalledWith({
      ...dispatcherV1Address,
      serviceIndex: position,
    });
    expect(reply).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-execution-build-unavailable' },
    });
  } else {
    expect(reply).toMatchObject({
      _tag: 'Success',
      success: {
        commandName: 'completeReservation',
        contractVersion: 1,
        payload: JSON.stringify({ payload, outcome }),
      },
    });
  }
});

it('rejects a caller-supplied continuation payload', async () => {
  const operation =
    dispatcherV1.contracts.dispatchWithContinuation.operations.reserve;
  const invalid = Reflect.apply(operation.make, undefined, [
    {
      payload: { reservationId: 'rsv_missing', expiresAt: 1 },
      continuationPayload: {},
    },
  ]);
  expect(await Effect.runPromise(Effect.result(invalid))).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'contract-program-operation-invalid' },
  });
});

it.each([
  {
    scenario: 'number instead of a string',
    expiresAt: 7,
    outcome: { _tag: 'Success', success: 7 },
  },
  {
    scenario: 'non-integer decoded value',
    expiresAt: 7,
    outcome: { _tag: 'Success', success: '7.5' },
  },
  {
    scenario: 'failure with a non-integer extra',
    expiresAt: -2,
    outcome: {
      _tag: 'Failure',
      failure: {
        _tag: 'ZerospinError',
        scope: 'contract',
        code: 'reservation-confirm-refused',
        message: 'Reservation could not be confirmed',
        status: null,
        extra: { expiresAt: '7.5' },
      },
    },
  },
] as const)(
  'keeps a matching Service assignment pending after a $scenario',
  async ({ expiresAt, outcome }) => {
    const source = serviceChain('dispatcher');
    const destination = serviceChain('reservations');
    const execute = ServiceChain.prototype.executeCommand;
    let invalid = true;
    let assignment: string | undefined;
    vi.spyOn(ServiceChain.prototype, 'executeCommand').mockImplementation(
      async function (this: ServiceChain, position) {
        const reply = await execute.call(this, position);
        if (
          this.key.serviceName !== 'reservations' ||
          reply.result._tag !== 'Success' ||
          !invalid
        ) {
          return reply;
        }
        const original = reply.result.success;
        expect(original.outcome).toMatchObject(
          expiresAt === 7
            ? { _tag: 'Success', success: '7' }
            : {
                _tag: 'Failure',
                failure: {
                  code: 'reservation-confirm-refused',
                  extra: { expiresAt: '-2' },
                },
              },
        );
        assignment = original.id;
        return {
          ...reply,
          result: {
            _tag: 'Success',
            success: {
              ...original,
              outcome: {
                ...outcome,
                finalizedAt: original.outcome.finalizedAt,
              },
            },
          },
        };
      },
    );
    const payload = { reservationId: 'rsv_typed', expiresAt };
    await runInDurableObject(source, ({ db }) => {
      db.run(
        sql`CREATE TRIGGER retain_typed_settlement BEFORE DELETE ON commandOperationOutbox BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
      );
    });
    const submission = await source.admitDirectCommand({
      command: {
        commandName: 'dispatchWithContinuation',
        contractVersion: 1,
        payload: JSON.stringify(payload),
        origin: 'direct',
        ...dispatcherV1Address,
      },
    });
    expect(submission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect.poll(() => assignment).toBeDefined();
    await evictDurableObject(source);
    expect(await runInDurableObject(source, readOperations)).toMatchObject([
      { serviceIndex: 1, operationIndex: 0, ...encodeSettlementColumns(null) },
    ]);
    expect(await runInDurableObject(source, serviceIndex)).toBe(1);
    await runInDurableObject(source, ({ db }) => {
      db.run(sql`DROP TRIGGER retain_typed_settlement`);
    });
    invalid = false;
    await evictDurableObject(source);
    await runDurableObjectAlarm(source);
    await expect
      .poll(() => runInDurableObject(source, readOperations))
      .toEqual([]);
    const original = (await destination.executeCommand({ serviceIndex: 1 }))
      .result;
    const child = (await source.executeCommand({ serviceIndex: 2 })).result;
    if (original._tag !== 'Success' || child._tag !== 'Success') {
      expect.fail('Missing original or continuation');
    }
    expect(original.success.id).toBe(assignment);
    expect(child.success.id).not.toBe(assignment);
    assert(child.success.origin === 'continuation');
    expect(JSON.parse(child.success.payload!)).toEqual({
      payload,
      outcome: Schema.encodeSync(CommandOutcomeSchema)(
        original.success.outcome,
      ),
    });
    expect(await runInDurableObject(source, serviceIndex)).toBe(2);
    expect(await runInDurableObject(destination, serviceIndex)).toBe(1);
  },
);

it('recovers an Aggregate assignment after an undeclared failure and retains the continuation refusal', async () => {
  const reservationId = 'rsv_aggregate_failure';
  const source = await openAccount('acc_failure');
  const destination = serviceChain('reservations');
  const execute = ServiceChain.prototype.executeCommand;
  let invalid = true;
  let assignment: string | undefined;
  vi.spyOn(ServiceChain.prototype, 'executeCommand').mockImplementation(
    async function (this: ServiceChain, position) {
      const reply = await execute.call(this, position);
      if (
        this.key.serviceName !== 'reservations' ||
        reply.result._tag !== 'Success' ||
        !invalid
      ) {
        return reply;
      }
      const original = reply.result.success;
      assignment = original.id;
      return {
        ...reply,
        result: {
          _tag: 'Success',
          success: {
            ...original,
            outcome: {
              _tag: 'Failure',
              failure: {
                _tag: 'ZerospinError',
                scope: 'contract',
                code: 'reservation-confirm-refused',
                message: 'Not a createReservation failure',
                status: null,
                extra: null,
              },
              finalizedAt: original.outcome.finalizedAt,
            },
          },
        },
      };
    },
  );
  const submission = await source.admitDirectCommand({
    command: {
      commandName: 'dispatchWithContinuation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId }),
      origin: 'direct',
      ...accountV1Address,
      aggregateId: 'acc_failure',
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() => runInDurableObject(destination, serviceIndex))
    .toBe(1);
  expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
    'Success',
  );
  await expect.poll(() => assignment).toBeDefined();
  await evictDurableObject(source);
  expect(await runInDurableObject(source, readOperations)).toMatchObject([
    { aggregateIndex: 1, operationIndex: 0, ...encodeSettlementColumns(null) },
  ]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(1);
  invalid = false;
  await evictDurableObject(source);
  await runDurableObjectAlarm(source);
  await expect.poll(() => runInDurableObject(source, aggregateIndex)).toBe(2);
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  const key = {
    systemId: getInstanceSystemId(),
    aggregateId: 'acc_failure',
    aggregateName: 'account',
    aggregateVersion: 1,
  };
  const history = await Effect.runPromise(getAggregateVersionChain({ key }));
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: { operations: [{ operationName: 'command' }] },
    });
  const child = (await source.getAggregateCommand({ aggregateIndex: 2 }))
    .result;
  if (child._tag !== 'Success' || child.success === null) {
    expect.fail('Expected the admitted Aggregate continuation');
  }
  const childId = child.success.id;
  const parent = (await source.executeCommand({ aggregateIndex: 1 })).result;
  if (parent._tag !== 'Success') expect.fail('Missing Aggregate parent');
  expect(childId).not.toBe(parent.success.id);
  expect(childId).toMatch(/^cmd_account_/u);
  const original = (await destination.executeCommand({ serviceIndex: 1 }))
    .result;
  if (original._tag !== 'Success') expect.fail('Missing original evaluation');
  expect(original.success).toMatchObject({
    id: assignment,
    outcome: { _tag: 'Success', success: null },
  });
  assert(child.success.origin === 'continuation');
  expect(JSON.parse(child.success.payload!)).toEqual({
    payload: { reservationId, expiresAt: 60_000 },
    outcome: Schema.encodeSync(CommandOutcomeSchema)(original.success.outcome),
  });
  const { payload } = child.success;
  expect(child).toMatchObject({
    _tag: 'Success',
    success: {
      origin: 'continuation',
      declaration: {
        commandName: 'dispatchWithContinuation',
        operationKey: 'reserve',
      },
      aggregateIndex: 2,
      sourceIndex: 1,
      operationIndex: 0,
      commandName: 'completeAggregateReservation',
      contractVersion: 1,
      aggregateVersion: 1,
      payload,
      outcome: {
        _tag: 'Failure',
        failure: { code: 'operation-row-not-found' },
        finalizedAt: expect.any(Date),
      },
    },
  });
  const rebuilt = await Effect.runPromise(
    getAggregateVersionChain({ key: { ...key, aggregateVersion: 2 } }),
  );
  await expect
    .poll(() => rebuilt.getEvaluatedCommand({ aggregateIndex: 2 }))
    .toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          id: childId,
          sourceIndex: 1,
          operationIndex: 0,
          aggregateIndex: 2,
          commandName: 'completeAggregateReservation',
          payload,
          outcome: {
            _tag: 'Failure',
            failure: { code: 'operation-row-not-found' },
          },
          operations: [],
        },
      },
    });
  const archive = await Effect.runPromise(
    getAggregateVersionArchive({ key: { ...key, firstAggregateIndex: 1 } }),
  );
  await expect
    .poll(() => archive.getRepoTableRows({ tableName: 'commands' }))
    .toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          rows: expect.arrayContaining([
            expect.objectContaining({
              aggregateIndex: 2,
              id: childId,
              sourceIndex: 1,
              operationIndex: 0,
              payload,
              operations: '[]',
            }),
          ]),
        },
      },
    });
  await runDurableObjectAlarm(source);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(2);
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
  expect(await runInDurableObject(destination, serviceIndex)).toBe(1);
}, 20_000);

it('records no operation or continuation when a Session command fails its guard', async () => {
  const aggregateId = 'acc_guard';
  const source = await openAccount(aggregateId);
  const command = {
    ...push,
    aggregateId,
    claims: { ...binding.claims, aggregateId },
    actorName: 'failure',
    commandName: 'dispatchWithContinuation',
    payload: JSON.stringify({ reservationId: 'rsv_guard' }),
  };
  expect(
    (await source.admitFromAggregateNode({ commands: [command] })).result._tag,
  ).toBe('Success');
  const evaluated = (await source.executeCommand({ aggregateIndex: 1 })).result;
  expect(evaluated).toMatchObject({
    _tag: 'Success',
    success: {
      outcome: { _tag: 'Failure', failure: { code: 'dispatch-guard-refused' } },
      operations: [],
    },
  });
  await runDurableObjectAlarm(source);
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(1);
  expect(
    await runInDurableObject(serviceChain('reservations'), serviceIndex),
  ).toBe(0);
});

const marketplaceRelease = system.services.marketplace.releases[1];

async function openShoppingShopper() {
  const systemId = getInstanceSystemId();
  const aggregateId = 'user_shopper';
  const user = { aggregateName: 'user', aggregateVersion: 1, aggregateId };
  const marketplace = { serviceName: 'marketplace', serviceVersion: 1 };
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${systemId}/${aggregateId}/user`,
  );
  const destination = serviceChain('marketplace');
  const api = getNativeSystemApi(systemId);
  const userDb = makeQueryDbVersion({
    models: system.aggregates.user.releases[1].models,
  });
  const marketplaceDb = makeQueryDbVersion({
    models: system.services.marketplace.releases[1].models,
  });
  const readBatches = api.executeAggregateQuery({
    ...user,
    query: userDb.findMany(userDb.models.cartSubmission),
  });
  const readCheckouts = api.executeServiceQuery({
    ...marketplace,
    query: marketplaceDb.findMany(marketplaceDb.models.checkout),
  });
  const readOrders = api.executeServiceQuery({
    ...marketplace,
    query: marketplaceDb.findMany(marketplaceDb.models.order),
  });
  const readReservations = api.executeServiceQuery({
    ...marketplace,
    query: marketplaceDb.findMany(marketplaceDb.models.promotionReservation),
  });

  const shopper = {
    nodeId: 'node_shopper',
    actorName: 'user',
    actorVersion: 1,
    sessionName: 'shopperSession',
    aggregateVersion: 1,
    claims: {
      aggregateId,
      identity: { userId: aggregateId },
      claims: {},
      identityBindings: {},
      projection: {},
    },
  };
  const session = {
    ...user,
    ...shopper,
    contractVersion: 1,
    sessionId: 'sesn_shopper',
  } as const;
  const registration = await source.registerNode({
    ...shopper,
    create: true,
  });
  expect(registration.result).toEqual({ _tag: 'Success', success: true });
  return {
    api,
    source,
    destination,
    session,
    readBatches,
    readCheckouts,
    readOrders,
    readReservations,
  };
}

it('recovers the original Shopping reservation before placing one order', async () => {
  const {
    api,
    source,
    destination,
    session,
    readBatches,
    readCheckouts,
    readOrders,
    readReservations,
  } = await openShoppingShopper();
  const cartId = 'crt_orders';
  const cartItemId = 'cit_socks';
  const product = { id: 'prd_socks', name: 'Socks', price: 4000 } as const;
  const promotion = {
    promotion: 'half-off',
    reservationId: 'prv_socks',
  } as const;
  const submissionId = 'csb_socks';
  const checkoutAttempt = {
    items: [{ cartItemId, productId: product.id, quantity: 1 }],
    promotion,
    maximumTotal: 2500,
  };
  const createdProduct = await Effect.runPromise(
    api.executeServiceCommand(marketplaceRelease, {
      contractName: 'createProduct',
      payload: { ...product, description: 'A pair of socks' },
    }),
  );
  expect(createdProduct._tag).toBe('Success');
  const deliveries: Parameters<ServiceChain['admitFromAggregateChain']>[0][] =
    [];
  const admit = ServiceChain.prototype.admitFromAggregateChain;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(function (this: ServiceChain, delivery) {
    if (this.key.serviceName === 'marketplace') {
      deliveries.push(delivery);
    }
    return admit.call(this, delivery);
  });
  let lostReplyAt: number | null = 2;
  const finalized = new Map<number, string>();
  const execute = ServiceChain.prototype.executeCommand;
  vi.spyOn(ServiceChain.prototype, 'executeCommand').mockImplementation(
    async function (this: ServiceChain, position) {
      const reply = await execute.call(this, position);
      if (
        this.key.serviceName === 'marketplace' &&
        position.serviceIndex === lostReplyAt &&
        reply.result._tag === 'Success'
      ) {
        finalized.set(position.serviceIndex, reply.result.success.id);
        throw new Error('Marketplace reply lost after execution');
      }
      return reply;
    },
  );

  const commands = [
    {
      commandName: 'addToCart',
      payload: {
        newCartId: cartId,
        newCartItemId: cartItemId,
        product: JSON.stringify(product),
        quantity: 1,
      },
    },
    {
      commandName: 'checkout',
      payload: {
        cartId,
        submissionId,
        attempt: JSON.stringify({
          ...checkoutAttempt,
          promotion: null,
          items: [{ cartItemId, productId: product.id, quantity: 2 }],
        }),
      },
    },
    { commandName: 'applyPromotion', payload: { cartId, ...promotion } },
    {
      commandName: 'checkout',
      payload: {
        cartId,
        submissionId,
        attempt: JSON.stringify(checkoutAttempt),
      },
    },
  ].map(({ commandName, payload }, index) => ({
    ...session,
    commandName,
    payload: JSON.stringify(payload),
    sessionIndex: index + 1,
    pushIndex: index + 1,
  }));
  const firstPush = await source.admitFromAggregateNode({
    commands: commands.slice(0, 2),
  });
  expect(firstPush.result._tag).toBe('Success');
  expect(
    (await source.executeCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      outcome: {
        _tag: 'Failure',
        failure: { code: 'checkout-cart-changed' },
      },
      operations: [],
    },
  });
  await runDurableObjectAlarm(source);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(2);
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
  expect(deliveries).toEqual([]);
  expect(await Effect.runPromise(readBatches)).toEqual([]);

  const secondPush = await source.admitFromAggregateNode({
    commands: commands.slice(2),
  });
  expect(secondPush.result._tag).toBe('Success');
  expect(
    (await source.executeCommand({ aggregateIndex: 4 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { outcome: { _tag: 'Success' } },
  });

  await expect.poll(() => finalized.has(2), { timeout: 5000 }).toBe(true);
  expect(deliveries.map(({ command }) => command.commandName)).not.toContain(
    'placeOrder',
  );
  expect(await Effect.runPromise(readCheckouts)).toEqual([]);
  expect(await runInDurableObject(source, readOperations)).toMatchObject([
    { aggregateIndex: 3, operationIndex: 1, ...encodeSettlementColumns(null) },
    { aggregateIndex: 4, operationIndex: 2, ...encodeSettlementColumns(null) },
  ]);
  expect(await Effect.runPromise(readReservations)).toMatchObject([
    { id: promotion.reservationId, status: 'reserved' },
  ]);

  lostReplyAt = 3;
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(source);
        return finalized.has(3);
      },
      { timeout: 5000 },
    )
    .toBe(true);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(4);
  expect(await Effect.runPromise(readBatches)).toMatchObject([
    { id: submissionId, batch: checkoutAttempt, submissionFailureId: null },
  ]);
  expect(await Effect.runPromise(readCheckouts)).toMatchObject([
    { submissionId, state: 'placed', total: 2000 },
  ]);
  lostReplyAt = null;
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(source);
        return runInDurableObject(source, aggregateIndex);
      },
      { timeout: 5000 },
    )
    .toBe(5);
  const firstPlacementAttempt = deliveries.findIndex(
    ({ command }) => command.commandName === 'placeOrder',
  );
  const firstReservation = deliveries[0];
  expect(firstReservation).toMatchObject({
    position: { sourceIndex: 3, operationIndex: 1 },
    command: { commandName: 'reservePromotion' },
  });
  expect(firstPlacementAttempt).toBeGreaterThanOrEqual(2);
  for (const delivery of deliveries.slice(0, firstPlacementAttempt)) {
    expect(delivery).toEqual(firstReservation);
  }
  const placement = deliveries[firstPlacementAttempt];
  if (!placement) expect.fail('Missing placement delivery');
  expect(placement.position).toEqual({ sourceIndex: 4, operationIndex: 2 });
  expect(JSON.parse(placement.command.payload)).toEqual({
    userId: session.aggregateId,
    cartId,
    submissionId,
    items: JSON.stringify(checkoutAttempt.items),
    promotion: JSON.stringify(promotion),
    maximumTotal: checkoutAttempt.maximumTotal,
  });
  const placementAttempts = deliveries.slice(firstPlacementAttempt);
  expect(placementAttempts.length).toBeGreaterThanOrEqual(2);
  for (const delivery of placementAttempts) {
    expect(delivery).toEqual(placement);
  }
  expect(
    (await source.executeCommand({ aggregateIndex: 5 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'finishCartSubmission',
      origin: 'continuation',
      sourceIndex: 4,
      operationIndex: 2,
      outcome: { _tag: 'Success' },
    },
  });
  expect(await Effect.runPromise(readBatches)).toMatchObject([
    { id: submissionId, batch: null },
  ]);
  const checkouts = await Effect.runPromise(readCheckouts);
  expect(checkouts).toMatchObject([
    { submissionId, state: 'placed', total: 2000 },
  ]);
  expect(await Effect.runPromise(readOrders)).toMatchObject([
    { checkoutId: checkouts[0]?.id, total: 2000 },
  ]);
  const executedPlacement = (
    await destination.executeCommand({ serviceIndex: 3 })
  ).result;
  if (executedPlacement._tag !== 'Success') {
    expect.fail('Missing placement evaluation');
  }
  expect(executedPlacement.success.outcome._tag).toBe('Success');
  expect(executedPlacement.success.id).toBe(checkouts[0]?.decisionId);
  expect(executedPlacement.success.id).toBe(finalized.get(3));
  expect(
    executedPlacement.success.operations.filter(
      ({ operationName }) => operationName === 'external',
    ),
  ).toMatchObject([{ externalContractName: 'processExternalPayment' }]);
}, 20_000);

it('evaluates the frozen Shopping checkout after a denied reservation', async () => {
  const {
    api,
    source,
    destination,
    session,
    readBatches,
    readCheckouts,
    readOrders,
    readReservations,
  } = await openShoppingShopper();
  const cartId = 'crt_orders';
  const cartItemId = 'cit_socks';
  const product = { id: 'prd_socks', name: 'Socks', price: 4000 } as const;
  const promotion = {
    promotion: 'half-off',
    reservationId: 'prv_socks',
  } as const;
  const submissionId = 'csb_socks';

  const createdProduct = await Effect.runPromise(
    api.executeServiceCommand(marketplaceRelease, {
      contractName: 'createProduct',
      payload: { ...product, description: 'A pair of socks' },
    }),
  );
  expect(createdProduct._tag).toBe('Success');

  // Keep a live hold for this cart so Marketplace denies its next reservation.
  const prior = await Effect.runPromise(
    api.executeServiceCommand(marketplaceRelease, {
      contractName: 'reservePromotion',
      payload: {
        userId: session.aggregateId,
        cartId,
        promotion: promotion.promotion,
        reservationId: 'prv_existing',
      },
    }),
  );
  expect(prior._tag).toBe('Success');

  const admission = await source.admitFromAggregateNode({
    commands: [
      {
        commandName: 'addToCart',
        payload: {
          newCartId: cartId,
          newCartItemId: cartItemId,
          product: JSON.stringify(product),
          quantity: 1,
        },
      },
      { commandName: 'applyPromotion', payload: { cartId, ...promotion } },
      {
        commandName: 'checkout',
        payload: {
          cartId,
          submissionId,
          attempt: JSON.stringify({
            items: [{ cartItemId, productId: product.id, quantity: 1 }],
            promotion,
            maximumTotal: 1500,
          }),
        },
      },
    ].map(({ commandName, payload }, index) => ({
      ...session,
      commandName,
      payload: JSON.stringify(payload),
      sessionIndex: index + 1,
      pushIndex: index + 1,
    })),
  });
  expect(admission.result._tag).toBe('Success');
  const checkout = await source.executeCommand({ aggregateIndex: 3 });
  expect(checkout.result).toMatchObject({
    _tag: 'Success',
    success: { outcome: { _tag: 'Success' } },
  });
  await expect
    .poll(
      async () => {
        await runDurableObjectAlarm(source);
        return runInDurableObject(source, aggregateIndex);
      },
      { timeout: 5000 },
    )
    .toBe(4);
  expect(await Effect.runPromise(readReservations)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: 'prv_existing', status: 'reserved' }),
      expect.objectContaining({
        id: promotion.reservationId,
        status: 'denied',
      }),
    ]),
  );

  const reservation = (await destination.executeCommand({ serviceIndex: 3 }))
    .result;
  expect(reservation).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'reservePromotion',
      sourceIndex: 2,
      operationIndex: 1,
      outcome: { _tag: 'Success' },
    },
  });
  const placement = (await destination.executeCommand({ serviceIndex: 4 }))
    .result;
  expect(placement).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'placeOrder',
      sourceIndex: 3,
      operationIndex: 2,
      outcome: { _tag: 'Success' },
    },
  });
  if (placement._tag !== 'Success') expect.fail('Missing placement evaluation');
  expect(
    placement.success.operations.filter(
      ({ operationName }) => operationName === 'external',
    ),
  ).toEqual([]);
  expect(await Effect.runPromise(readCheckouts)).toMatchObject([
    {
      submissionId,
      decisionId: placement.success.id,
      state: 'refused',
      total: 2000,
      refusalReason: 'maximum-total-exceeded',
    },
  ]);
  expect(await Effect.runPromise(readOrders)).toEqual([]);
  expect(await Effect.runPromise(readBatches)).toMatchObject([
    { id: submissionId, batch: null, submissionFailureId: null },
  ]);
}, 20_000);

function marketplaceAdmissionRefusal(
  destination: ServiceChain['key'],
  delivery: Parameters<ServiceChain['admitFromAggregateChain']>[0],
) {
  return {
    result: {
      _tag: 'Success',
      success: {
        _tag: 'AdmissionRefused',
        destination,
        source: aggregateCommandProducer.address(delivery.source),
        position: delivery.position,
        command: delivery.command,
        diagnostic: 'command-admission-grant-invalid',
      },
    },
    telemetry: emptyTelemetryBatch(),
  } as const;
}

it('resolves a definitive Shopping reservation admission refusal before placement', async () => {
  const { api, source, destination, session, readCheckouts, readReservations } =
    await openShoppingShopper();
  const cartId = 'crt_orders';
  const cartItemId = 'cit_socks';
  const submissionId = 'csb_socks';
  const product = { id: 'prd_socks', name: 'Socks', price: 4000 } as const;
  const promotion = { promotion: 'half-off', reservationId: 'prv_socks' };
  const createdProduct = await Effect.runPromise(
    api.executeServiceCommand(marketplaceRelease, {
      contractName: 'createProduct',
      payload: { ...product, description: 'A pair of socks' },
    }),
  );
  expect(createdProduct._tag).toBe('Success');

  const releaseReservation = Promise.withResolvers<void>();
  const releasePlacement = Promise.withResolvers<void>();
  const deliveries: Parameters<ServiceChain['admitFromAggregateChain']>[0][] =
    [];
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromAggregateChain;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, delivery) {
    if (this.key.serviceName === 'marketplace') {
      deliveries.push(delivery);
      const { sourceIndex, operationIndex } = delivery.position;
      if (
        delivery.command.commandName === 'reservePromotion' &&
        sourceIndex === 2 &&
        operationIndex === 1
      ) {
        await releaseReservation.promise;
        return marketplaceAdmissionRefusal(this.key, delivery);
      }
      if (delivery.command.commandName === 'placeOrder') {
        // Hold admission while the test observes the preceding settlement.
        await releasePlacement.promise;
      }
    }
    return admit.call(this, delivery);
  });

  try {
    const admission = await source.admitFromAggregateNode({
      commands: [
        {
          commandName: 'addToCart',
          payload: {
            newCartId: cartId,
            newCartItemId: cartItemId,
            product: JSON.stringify(product),
            quantity: 1,
          },
        },
        { commandName: 'applyPromotion', payload: { cartId, ...promotion } },
        {
          commandName: 'checkout',
          payload: {
            cartId,
            submissionId,
            attempt: JSON.stringify({
              items: [{ cartItemId, productId: product.id, quantity: 1 }],
              promotion,
              maximumTotal: 1500,
            }),
          },
        },
      ].map(({ commandName, payload }, index) => ({
        ...session,
        commandName,
        payload: JSON.stringify(payload),
        sessionIndex: index + 1,
        pushIndex: index + 1,
      })),
    });
    expect(admission.result._tag).toBe('Success');
    expect(
      (await source.executeCommand({ aggregateIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { _tag: 'Success' } },
    });
    await expect.poll(() => deliveries.length).toBeGreaterThan(0);
    expect(await runInDurableObject(source, readOperations)).toMatchObject([
      {
        aggregateIndex: 2,
        operationIndex: 1,
        ...encodeSettlementColumns(null),
      },
      {
        aggregateIndex: 3,
        operationIndex: 2,
        ...encodeSettlementColumns(null),
      },
    ]);
    expect(await Effect.runPromise(readCheckouts)).toEqual([]);

    await runInDurableObject(destination, () => {
      expect(deliveries).toMatchObject([
        {
          position: { sourceIndex: 2, operationIndex: 1 },
          command: { commandName: 'reservePromotion' },
        },
      ]);
      releaseReservation.resolve();
    });
    await expect.poll(() => deliveries.length).toBe(2);
    expect(deliveries[1]).toMatchObject({
      position: { sourceIndex: 3, operationIndex: 2 },
      command: { commandName: 'placeOrder' },
    });
    const operations = await runInDurableObject(source, readOperations);
    const reservation = operations.find(
      ({ operationIndex }) => operationIndex === 1,
    );
    if (reservation) {
      expect(reservation).toMatchObject({
        admissionRefused: 1,
        disposition: null,
        result: null,
        finalizedAt: null,
      });
    }
    expect(operations.at(-1)).toMatchObject({
      aggregateIndex: 3,
      operationIndex: 2,
      ...encodeSettlementColumns(null),
    });
  } finally {
    await runInDurableObject(destination, () => {
      releaseReservation.resolve();
      releasePlacement.resolve();
    });
  }

  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return runInDurableObject(source, readOperations);
    })
    .toEqual([]);
  expect(refusals).toMatchObject([
    {
      payload: {
        sourceIndex: 2,
        operationIndex: 1,
        destinationCommandName: 'reservePromotion',
        refusalCode: 'command-admission-grant-invalid',
      },
    },
  ]);
  expect(await Effect.runPromise(readReservations)).toEqual([]);
  const placement = (await destination.executeCommand({ serviceIndex: 2 }))
    .result;
  expect(placement).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'placeOrder',
      sourceIndex: 3,
      operationIndex: 2,
      outcome: { _tag: 'Success' },
    },
  });
  if (placement._tag !== 'Success') expect.fail('Missing placement evaluation');
  expect(await Effect.runPromise(readCheckouts)).toMatchObject([
    { submissionId, decisionId: placement.success.id, state: 'refused' },
  ]);
}, 20_000);

it('retains a retryable Shopping batch after a definitive placement admission refusal', async () => {
  const {
    api,
    source,
    destination,
    session,
    readBatches,
    readCheckouts,
    readOrders,
  } = await openShoppingShopper();
  const cartId = 'crt_orders';
  const cartItemId = 'cit_socks';
  const submissionId = 'csb_socks';
  const product = { id: 'prd_socks', name: 'Socks', price: 4000 } as const;
  const attempt = {
    items: [{ cartItemId, productId: product.id, quantity: 1 }],
    promotion: null,
    maximumTotal: 1500,
  };
  const createdProduct = await Effect.runPromise(
    api.executeServiceCommand(marketplaceRelease, {
      contractName: 'createProduct',
      payload: { ...product, description: 'A pair of socks' },
    }),
  );
  expect(createdProduct._tag).toBe('Success');

  const placements: Parameters<ServiceChain['admitFromAggregateChain']>[0][] =
    [];
  const admit = ServiceChain.prototype.admitFromAggregateChain;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, delivery) {
    if (
      this.key.serviceName === 'marketplace' &&
      delivery.command.commandName === 'placeOrder'
    ) {
      placements.push(delivery);
      const { sourceIndex, operationIndex } = delivery.position;
      if (sourceIndex === 2 && operationIndex === 2) {
        return marketplaceAdmissionRefusal(this.key, delivery);
      }
    }
    return admit.call(this, delivery);
  });

  const admission = await source.admitFromAggregateNode({
    commands: [
      {
        commandName: 'addToCart',
        payload: {
          newCartId: cartId,
          newCartItemId: cartItemId,
          product: JSON.stringify(product),
          quantity: 1,
        },
      },
      {
        commandName: 'checkout',
        payload: { cartId, submissionId, attempt: JSON.stringify(attempt) },
      },
    ].map(({ commandName, payload }, index) => ({
      ...session,
      commandName,
      payload: JSON.stringify(payload),
      sessionIndex: index + 1,
      pushIndex: index + 1,
    })),
  });
  expect(admission.result._tag).toBe('Success');
  const checkout = (await source.executeCommand({ aggregateIndex: 2 })).result;
  if (checkout._tag !== 'Success') expect.fail('Missing checkout evaluation');
  expect(checkout.success.outcome._tag).toBe('Success');

  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return runInDurableObject(source, readOperations);
    })
    .toEqual([]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(3);
  const continuation = (await source.executeCommand({ aggregateIndex: 3 }))
    .result;
  expect(continuation).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'finishCartSubmission',
      origin: 'continuation',
      sourceIndex: 2,
      operationIndex: 2,
      outcome: { _tag: 'Success' },
    },
  });
  if (continuation._tag !== 'Success') {
    expect.fail('Missing User failure continuation');
  }
  const failureId = continuation.success.id;
  expect(failureId).not.toBe(checkout.success.id);
  assert(continuation.success.origin === 'continuation');
  expect(JSON.parse(continuation.success.payload!)).toEqual({
    payload: {
      userId: session.aggregateId,
      cartId,
      submissionId,
      ...attempt,
      items: JSON.stringify(attempt.items),
    },
    outcome: { _tag: 'AdmissionRefused' },
  });
  const failedBatches = await Effect.runPromise(readBatches);
  expect(failedBatches).toMatchObject([
    { id: submissionId, cartId, submissionFailureId: failureId },
  ]);
  expect(failedBatches[0]?.batch).toEqual(attempt);
  expect(placements).toMatchObject([
    { position: { sourceIndex: 2, operationIndex: 2 } },
  ]);
  expect(await runInDurableObject(destination, serviceIndex)).toBe(1);
  expect(await Effect.runPromise(readCheckouts)).toEqual([]);
  expect(await Effect.runPromise(readOrders)).toEqual([]);
  expect(
    await runInDurableObject(destination, ({ db, schema }) => ({
      pending: db.select().from(schema.pendingExternalOperations).all(),
      outbox: db.select().from(schema.externalOperationOutbox).all(),
      progress: db.select().from(schema.externalInvocationProgress).all(),
    })),
  ).toEqual({ pending: [], outbox: [], progress: [] });

  const retry = await source.admitFromAggregateNode({
    commands: [
      {
        ...session,
        commandName: 'checkout',
        sessionIndex: 3,
        pushIndex: 3,
        payload: JSON.stringify({
          cartId,
          submissionId,
          attempt: JSON.stringify({ retryOf: failureId }),
        }),
      },
    ],
  });
  expect(retry.result._tag).toBe('Success');
  expect(
    (await source.executeCommand({ aggregateIndex: 4 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { outcome: { _tag: 'Success' } },
  });
  await expect
    .poll(async () => {
      await runDurableObjectAlarm(source);
      return runInDurableObject(source, aggregateIndex);
    })
    .toBe(5);
  expect(await Effect.runPromise(readCheckouts)).toMatchObject([
    { submissionId, state: 'refused', refusalReason: 'maximum-total-exceeded' },
  ]);
  expect(placements).toMatchObject([
    { position: { sourceIndex: 2, operationIndex: 2 } },
    { position: { sourceIndex: 4, operationIndex: 1 } },
  ]);
  expect(placements[1]?.command.payload).toBe(placements[0]?.command.payload);
  expect(
    (await source.executeCommand({ aggregateIndex: 5 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'finishCartSubmission',
      outcome: { _tag: 'Success' },
    },
  });
  expect(await Effect.runPromise(readBatches)).toMatchObject([
    { id: submissionId, batch: null, submissionFailureId: null },
  ]);
}, 20_000);

// 1. Pause two submissions after validation. 2. Admit and compact a competing push.
// 3. Resolve the exact retry and roll back the conflicting page. 4. Finalize an authored failure.
it('resolves concurrent retries across compaction and finalizes an authored program failure', async () => {
  const source = await openAccount('acc_actor_failure');
  const actorCommand = {
    commandName: 'recordActorNote',
    contractVersion: 1,
    payload: JSON.stringify({ note: '' }),
    ...accountV1Address,
    aggregateId: 'acc_actor_failure',
    actorName: 'failure',
    actorVersion: 1,
    claims: { ...binding.claims, aggregateId: 'acc_actor_failure' },
    nodeId: 'node_failure',
    sessionName: 'viewer',
    sessionId: 'sesn_failure' as const,
    sessionIndex: 1,
    pushIndex: 1,
  };
  const before = await runInDurableObject(source, readAdmission);
  const invalid = {
    ...actorCommand,
    sessionIndex: 2,
    pushIndex: 2,
    payload: '{"note":42}',
  };
  expect(
    (await source.admitFromAggregateNode({ commands: [actorCommand, invalid] }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-chain-command-invalid' },
  });
  expect(await runInDurableObject(source, readAdmission)).toEqual(before);
  // 1. Both callers see a fresh position before either enters its transaction.
  const exactReady = Promise.withResolvers<void>();
  const conflictReady = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  await runInDurableObject(source, ({ repoAlarms }) => {
    const commit = repoAlarms.commitWithRecovery;
    const delayed = vi.spyOn(repoAlarms, 'commitWithRecovery');
    for (const ready of [exactReady, conflictReady]) {
      delayed.mockImplementationOnce(transaction =>
        Effect.promise(() => {
          ready.resolve();
          return resume.promise;
        }).pipe(Effect.andThen(commit(transaction))),
      );
    }
  });
  const exact = source.admitFromAggregateNode({ commands: [actorCommand] });
  await runInDurableObject(source, () => exactReady.promise);
  const conflicting = source.admitFromAggregateNode({
    commands: [
      { ...actorCommand, nodeId: 'node_other' },
      { ...actorCommand, payload: '{"note":"changed"}' },
    ],
  });
  await runInDurableObject(source, () => conflictReady.promise);

  // 2. The competing push completes while the delayed pages are still fresh to their callers.
  const original = (
    await source.admitFromAggregateNode({ commands: [actorCommand] })
  ).result;
  expect(original._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      outcome: {
        _tag: 'Failure',
        failure: { code: 'actor-command-refused' },
      },
    },
  });
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  // Compaction leaves the original input in published AggregateVersionChain history.
  await expect
    .poll(
      () =>
        runInDurableObject(
          source,
          ({ db, schema }) =>
            db.select().from(schema.commandProgress).get()
              ?.compactedThroughIndex,
        ),
      { timeout: 6000 },
    )
    .toBe(1);
  // 3. Both retries need published history. The conflicting page must commit nothing.
  const compacted = await runInDurableObject(source, readAdmission);
  await runInDurableObject(source, () => resume.resolve());
  expect((await exact).result).toEqual(original);
  expect((await conflicting).result).toMatchObject({
    failure: { code: 'node-admission-conflict' },
  });
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(
    (
      await source.admitFromAggregateNode({
        commands: [{ ...actorCommand, payload: 'invalid JSON' }],
      })
    ).result,
  ).toMatchObject({ failure: { code: 'node-admission-conflict' } });
  expect(await runInDurableObject(source, readAdmission)).toEqual(compacted);
  // 4. The next position can still be admitted independently of execution.
  const throwingCommand = {
    ...actorCommand,
    payload: JSON.stringify({ note: 'throw' }),
    sessionIndex: 2,
    pushIndex: 2,
  };
  const admission = (
    await source.admitFromAggregateNode({
      commands: [actorCommand, throwingCommand],
    })
  ).result;
  expect(admission).toEqual({
    _tag: 'Success',
    success: [
      { _tag: 'Admitted', id: expect.stringMatching(/^cmd_account_/) },
      { _tag: 'Admitted', id: expect.stringMatching(/^cmd_account_/) },
    ],
  });
  expect(
    (
      await source.admitFromAggregateNode({
        commands: [actorCommand],
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: [{ _tag: 'AlreadyAdmitted' }] });
  expect(
    (
      await source.admitFromAggregateNode({
        commands: [{ ...actorCommand, payload: 'changed older input' }],
      })
    ).result,
  ).toMatchObject({ failure: { code: 'node-admission-conflict' } });
  expect((await runInDurableObject(source, readAdmission)).nodes).toMatchObject(
    [{ nodeId: actorCommand.nodeId, lastPushIndex: 2 }],
  );
  if (admission._tag !== 'Success') expect.fail('Expected both admissions');
  const admitted = admission.success[1];
  if (admitted?._tag !== 'Admitted') expect.fail('Expected the next admission');
  const position = { aggregateIndex: 2 };
  const evaluation = (await source.executeCommand(position)).result;
  expect(evaluation).toMatchObject({
    _tag: 'Success',
    success: {
      ...position,
      id: admitted.id,
      operations: [],
      outcome: {
        _tag: 'Failure',
        failure: { code: 'contract-program-failed' },
        finalizedAt: expect.any(Date),
      },
    },
  });
  if (evaluation._tag !== 'Success') expect.fail('Expected an evaluation');
  expect((await source.getAggregateCommand(position)).result).toMatchObject({
    _tag: 'Success',
    success: { id: admitted.id, outcome: evaluation.success.outcome },
  });
}, 20_000);

it('settles an Aggregate operation after an exact refusal and retries a rolled back append', async () => {
  const source = await openAccount('acc_admission_handler');
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromAggregateChain;
  const releaseExactReply = Promise.withResolvers<void>();
  let replied = false;
  let refuseExactOperation = false;
  let exactRefusals = 0;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, props) {
    if (refuseExactOperation) {
      exactRefusals += 1;
      await releaseExactReply.promise;
      return {
        result: {
          _tag: 'Success',
          success: {
            _tag: 'AdmissionRefused',
            destination: this.key,
            source: aggregateCommandProducer.address(props.source),
            position: props.position,
            command: props.command,
            diagnostic: 'command-admission-grant-invalid',
          },
        },
        telemetry: emptyTelemetryBatch(),
      };
    }
    const reply = await admit.call(this, {
      ...props,
      command: { ...props.command, serviceName: 'wrong-service' },
    });
    replied = true;
    return reply;
  });
  const submission = await source.admitDirectCommand({
    command: {
      commandName: 'dispatchWithContinuation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_admission_handler' }),
      origin: 'direct',
      ...accountV1Address,
      aggregateId: 'acc_admission_handler',
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(() => replied).toBe(true);
  await runDurableObjectAlarm(source);
  expect(refusals).toEqual([]);
  expect(await runInDurableObject(source, readOperations)).toMatchObject([
    { aggregateIndex: 1, operationIndex: 0, ...encodeSettlementColumns(null) },
  ]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(1);
  expect(
    await runInDurableObject(serviceChain('reservations'), serviceIndex),
  ).toBe(0);
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  refuseExactOperation = true;
  await evictDurableObject(source);
  const alarm = runDurableObjectAlarm(source);
  try {
    await expect.poll(() => exactRefusals).toBe(1);
    await runInDurableObject(source, ({ db }) => {
      db.run(
        sql`CREATE TRIGGER block_refused_child BEFORE DELETE ON commandOperationOutbox BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
      );
    });
  } finally {
    releaseExactReply.resolve();
  }
  await alarm;
  await expect
    .poll(() => runInDurableObject(source, readOperations))
    .toMatchObject([
      {
        admissionRefused: 1,
        disposition: null,
        result: null,
        finalizedAt: null,
      },
    ]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(1);
  await runInDurableObject(source, ({ db }) => {
    db.run(sql`DROP TRIGGER block_refused_child`);
  });
  await evictDurableObject(source);
  await runDurableObjectAlarm(source);
  await expect.poll(() => runInDurableObject(source, aggregateIndex)).toBe(2);
  const child = (await source.executeCommand({ aggregateIndex: 2 })).result;
  if (child._tag !== 'Success') expect.fail('Missing Aggregate continuation');
  expect(child.success).toMatchObject({
    id: expect.stringMatching(/^cmd_account_/u),
    commandName: 'completeAggregateReservation',
    sourceIndex: 1,
    operationIndex: 0,
    aggregateIndex: 2,
    declaration: {
      commandName: 'dispatchWithContinuation',
      operationKey: 'reserve',
    },
  });
  assert(child.success.origin === 'continuation');
  expect(JSON.parse(child.success.payload!)).toEqual({
    payload: { reservationId: 'rsv_admission_handler', expiresAt: 60_000 },
    outcome: { _tag: 'AdmissionRefused' },
  });
  await runDurableObjectAlarm(source);
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(2);
  expect(
    await runInDurableObject(serviceChain('reservations'), serviceIndex),
  ).toBe(0);
  expect(exactRefusals).toBe(1);
}, 20_000);

it('admits one Service continuation after an exact pre-admission refusal and append rollback', async () => {
  const source = serviceChain('dispatcher');
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromServiceChain;
  await source.awaitStartup();
  await runInDurableObject(source, ({ db }) => {
    db.run(
      sql`CREATE TRIGGER block_refused_child BEFORE DELETE ON commandOperationOutbox BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
    );
  });
  let attempts = 0;
  vi.spyOn(ServiceChain.prototype, 'admitFromServiceChain').mockImplementation(
    async function (this: ServiceChain, props) {
      if (this.key.serviceName !== 'reservations') {
        return admit.call(this, props);
      }
      attempts += 1;
      return {
        result: {
          _tag: 'Success',
          success: {
            _tag: 'AdmissionRefused',
            destination: this.key,
            source: serviceCommandProducer.address(props.source),
            position: props.position,
            command: props.command,
            diagnostic: 'command-admission-grant-invalid',
          },
        },
        telemetry: emptyTelemetryBatch(),
      };
    },
  );
  const submission = await source.admitDirectCommand({
    command: {
      commandName: 'dispatchWithContinuation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_refused',
        expiresAt: 60000,
      }),
      origin: 'direct',
      ...dispatcherV1Address,
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() => refusals)
    .toMatchObject([
      {
        level: 'error',
        payload: {
          source: {
            systemId: getInstanceSystemId(),
            serviceName: 'dispatcher',
          },
          sourceIndex: 1,
          operationIndex: 0,
          destination: { serviceName: 'reservations', serviceVersion: 2 },
          destinationCommandName: 'confirmReservation',
          destinationContractVersion: 1,
          refusalCode: 'command-admission-grant-invalid',
        },
      },
    ]);
  await expect
    .poll(() => runInDurableObject(source, readOperations))
    .toMatchObject([
      {
        serviceIndex: 1,
        operationIndex: 0,
        admissionRefused: 1,
        disposition: null,
        result: null,
        finalizedAt: null,
      },
    ]);
  expect(await runInDurableObject(source, serviceIndex)).toBe(1);
  await runInDurableObject(source, ({ db }) => {
    db.run(sql`DROP TRIGGER block_refused_child`);
  });
  await evictDurableObject(source);
  await runDurableObjectAlarm(source);
  await expect.poll(() => runInDurableObject(source, serviceIndex)).toBe(2);
  const child = (await source.executeCommand({ serviceIndex: 2 })).result;
  if (child._tag !== 'Success') expect.fail('Missing continuation');
  expect(child.success).toMatchObject({
    id: expect.stringMatching(/^cmd_dispatcher_/u),
    serviceIndex: 2,
    sourceIndex: 1,
    operationIndex: 0,
    origin: 'continuation',
    declaration: {
      commandName: 'dispatchWithContinuation',
      extension: true,
      operationKey: 'reserveWithOffset',
    },
    commandName: 'completeExtendedReservation',
    outcome: { _tag: 'Success', success: null },
  });
  assert(child.success.origin === 'continuation');
  expect(JSON.parse(child.success.payload!)).toEqual({
    payload: { reservationId: 'rsv_refused', expiresAt: 60_000 },
    outcome: { _tag: 'AdmissionRefused' },
  });
  await runDurableObjectAlarm(source);
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
  expect(await runInDurableObject(source, serviceIndex)).toBe(2);
  expect(
    await runInDurableObject(serviceChain('reservations'), serviceIndex),
  ).toBe(0);
  expect(attempts).toBe(1);
  expect(refusals).toHaveLength(1);
}, 20_000);

it('logs independent admission refusals from an Aggregate source', async () => {
  const source = await openAccount('acc_source');
  const refusals = captureAdmissionRefusals();
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, props) {
    return {
      result: {
        _tag: 'Success',
        success: {
          _tag: 'AdmissionRefused',
          destination: this.key,
          source: aggregateCommandProducer.address(props.source),
          position: props.position,
          command: props.command,
          diagnostic: 'command-admission-grant-invalid',
        },
      },
      telemetry: emptyTelemetryBatch(),
    };
  });
  vi.spyOn(
    AggregateChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: AggregateChain, props) {
    return {
      result: {
        _tag: 'Success',
        success: {
          _tag: 'AdmissionRefused',
          destination: this.key,
          source: aggregateCommandProducer.address(props.source),
          position: props.position,
          command: props.command,
          diagnostic: 'command-admission-grant-invalid',
        },
      },
      telemetry: emptyTelemetryBatch(),
    };
  });
  const submission = await source.admitDirectCommand({
    command: {
      commandName: 'dispatchWork',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_refused_aggregate',
        expiresAt: 60000,
        aggregateId: 'acc_destination',
      }),
      origin: 'direct',
      ...accountV1Address,
      aggregateId: 'acc_source',
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() => refusals)
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          level: 'error',
          payload: expect.objectContaining({
            sourceIndex: 1,
            operationIndex: 0,
            destination: { serviceName: 'reservations', serviceVersion: 2 },
            refusalCode: 'command-admission-grant-invalid',
          }),
        }),
        expect.objectContaining({
          level: 'error',
          payload: expect.objectContaining({
            sourceIndex: 1,
            operationIndex: 1,
            destination: {
              aggregateName: 'account',
              aggregateId: 'acc_destination',
              aggregateVersion: 2,
            },
            refusalCode: 'command-admission-grant-invalid',
          }),
        }),
      ]),
    );
  expect(refusals).toHaveLength(2);
  expect(
    await runInDurableObject(serviceChain('reservations'), serviceIndex),
  ).toBe(0);
  expect(
    await runInDurableObject(
      await openAccount('acc_destination'),
      aggregateIndex,
    ),
  ).toBe(0);
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
}, 20_000);

it.each([
  { scenario: 'a lost reply', code: null },
  { scenario: 'a stale position', code: 'recorded-command-position-stale' },
  {
    scenario: 'a conflicting reply',
    code: 'service-recorded-command-conflict',
  },
] as const)(
  'recovers the assigned Service command after $scenario while another destination progresses',
  async ({ code }) => {
    const source = serviceChain('dispatcher');
    const destination = serviceChain('reservations');
    const other = await openAccount('acc_destination');
    const serviceAdmission = ServiceChain.prototype.admitFromServiceChain;
    const uncertainAttempts: number[] = [];
    const recoveredAttempts: number[] = [];
    let uncertain = true;
    vi.spyOn(
      ServiceChain.prototype,
      'admitFromServiceChain',
    ).mockImplementation(async function (this: ServiceChain, props) {
      const reply = await serviceAdmission.call(this, props);
      if (!uncertain) {
        recoveredAttempts.push(props.position.sourceIndex);
        return reply;
      }
      uncertainAttempts.push(props.position.sourceIndex);
      if (props.position.sourceIndex !== 1) return reply;
      if (code === null) throw new Error('Lost admission reply after commit');
      return {
        result: {
          _tag: 'Failure',
          failure: await Effect.runPromise(
            encodeError(makeZerospinError(code)),
          ),
        },
        telemetry: emptyTelemetryBatch(),
      };
    });
    for (const [commandName, payload] of [
      [
        'dispatchWithContinuation',
        { reservationId: 'rsv_first', expiresAt: -2 },
      ],
      [
        'dispatchWork',
        {
          reservationId: 'rsv_second',
          expiresAt: 60_000,
          aggregateId: 'acc_destination',
        },
      ],
    ] as const) {
      const result = await source.admitDirectCommand({
        command: {
          origin: 'direct',
          ...dispatcherV1Address,
          contractVersion: 1,
          commandName,
          payload: JSON.stringify(payload),
        },
      });
      expect(result.result._tag).toBe('Success');
    }
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(source);
    // The first admission commits before the dispatcher receives an uncertain reply.
    await expect
      .poll(() => runInDurableObject(destination, serviceIndex))
      .toBe(1);
    await runDurableObjectAlarm(source);
    await expect.poll(() => runInDurableObject(other, aggregateIndex)).toBe(1);
    expect(uncertainAttempts).toEqual([1]);
    expect(await runInDurableObject(source, serviceIndex)).toBe(2);
    await expect
      .poll(() => runInDurableObject(source, readOperations))
      .toMatchObject([
        {
          serviceIndex: 1,
          operationIndex: 0,
          ...encodeSettlementColumns(null),
        },
        {
          serviceIndex: 2,
          operationIndex: 0,
          ...encodeSettlementColumns(null),
        },
      ]);
    const assignment = (
      await destination.getServiceCommand({ serviceIndex: 1 })
    ).result;
    if (assignment._tag !== 'Success' || assignment.success === null) {
      expect.fail('Destination did not retain the first assignment');
    }
    expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(destination);
    await expect
      .poll(() => runInDurableObject(destination, readCommands))
      .toEqual([]);
    await evictDurableObject(destination);
    await evictDurableObject(source);
    await source.awaitStartup();
    await runInDurableObject(source, ({ db }) => {
      db.run(
        sql`CREATE TRIGGER block_first_child BEFORE DELETE ON commandOperationOutbox WHEN OLD.serviceIndex = 1 BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
      );
    });
    uncertain = false;
    await runDurableObjectAlarm(source);
    await expect
      .poll(() => runInDurableObject(source, readOperations))
      .toMatchObject([
        {
          serviceIndex: 1,
          admissionRefused: 0,
          disposition: 'Failure',
          finalizedAt: expect.any(Number),
        },
      ]);
    const [settlement] = await runInDurableObject(source, readOperations);
    if (!settlement) expect.fail('Missing retained Service settlement');
    const { destinationOutcome: retainedOutcome } = Effect.runSync(
      restoreSettlementRow(settlement),
    );
    // Startup may retry the frozen first position before the fault is lifted.
    expect([...new Set(uncertainAttempts)]).toEqual([1]);
    expect(recoveredAttempts).toEqual([1, 2]);
    expect(await runInDurableObject(source, serviceIndex)).toBe(2);
    expect(
      await runInDurableObject(destination, ({ db, schema }) =>
        db.select().from(schema.recordedCommandCheckpoints).all(),
      ),
    ).toMatchObject([
      { sourceIndex: 2, operationIndex: 0, destinationIndex: 2 },
    ]);
    await runInDurableObject(source, ({ db }) => {
      db.run(sql`DROP TRIGGER block_first_child`);
    });
    await evictDurableObject(source);
    await runDurableObjectAlarm(source);
    await expect
      .poll(
        async () =>
          (await source.getServiceCommand({ serviceIndex: 3 })).result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          id: expect.stringMatching(/^cmd_dispatcher_/u),
          serviceIndex: 3,
          sourceIndex: 1,
          operationIndex: 0,
          commandName: 'completeReservation',
        },
      });
    const child = (await source.executeCommand({ serviceIndex: 3 })).result;
    if (child._tag !== 'Success') expect.fail('Missing recovered continuation');
    const original = (await destination.executeCommand({ serviceIndex: 1 }))
      .result;
    if (original._tag !== 'Success') expect.fail('Missing original evaluation');
    expect(original.success.id).toBe(assignment.success.id);
    expect(retainedOutcome).toEqual(original.success.outcome);
    expect(child.success.id).not.toBe(original.success.id);
    assert(child.success.origin === 'continuation');
    expect(JSON.parse(child.success.payload!)).toEqual({
      payload: { reservationId: 'rsv_first', expiresAt: -2 },
      outcome: Schema.encodeSync(CommandOutcomeSchema)(
        original.success.outcome,
      ),
    });
    expect(await runInDurableObject(source, readOperations)).toEqual([]);
    expect(await runInDurableObject(source, serviceIndex)).toBe(3);
    expect(recoveredAttempts).toEqual([1, 2]);
  },
  20_000,
);

function loseCommittedReply<
  CHAIN,
  INPUT extends { source: unknown; command: unknown },
  REPLY extends { result: { _tag: string } },
>(
  admit: (this: CHAIN, props: INPUT) => Promise<REPLY>,
  control: {
    lose: boolean;
    attempts: { source: unknown; command: unknown; result: unknown }[];
  },
) {
  return async function (this: CHAIN, props: INPUT) {
    const reply = await admit.call(this, props);
    if (reply.result._tag === 'Success') {
      control.attempts.push({
        source: props.source,
        command: props.command,
        result: reply.result,
      });
      if (control.lose) throw new Error('Lost admission reply after commit');
    }
    return reply;
  };
}

const dispatchers = [
  {
    name: 'ServiceChain',
    open: async () => {
      const dispatcher = serviceChain('dispatcher');
      return {
        dispatcher,
        origin: undefined,
        producer: {
          systemId: getInstanceSystemId(),
          serviceName: 'dispatcher',
        },
        read: (serviceIndex: number) =>
          dispatcher.getServiceCommand({ serviceIndex }),
      };
    },
  },
  {
    name: 'AggregateChain',
    open: async () => {
      const origin = await openAccount('acc_source');
      return {
        origin,
        dispatcher: undefined,
        producer: {
          systemId: getInstanceSystemId(),
          aggregateName: 'account',
          aggregateId: 'acc_source',
        },
        read: (aggregateIndex: number) =>
          origin.getAggregateCommand({ aggregateIndex }),
      };
    },
  },
];

it.each(dispatchers)(
  '$name retries frozen deliveries using producer coverage after receiver pruning and eviction',
  async ({ open }) => {
    const service = serviceChain('reservations');
    const aggregate = await openAccount('acc_destination');
    const serviceReplies = { lose: true, attempts: [] };
    const aggregateReplies = { lose: true, attempts: [] };
    const services = ServiceChain.prototype;
    const aggregates = AggregateChain.prototype;
    const {
      admitFromServiceChain: serviceFromService,
      admitFromAggregateChain: serviceFromAggregate,
    } = services;
    const {
      admitFromServiceChain: aggregateFromService,
      admitFromAggregateChain: aggregateFromAggregate,
    } = aggregates;
    vi.spyOn(services, 'admitFromServiceChain').mockImplementation(
      loseCommittedReply(serviceFromService, serviceReplies),
    );
    vi.spyOn(services, 'admitFromAggregateChain').mockImplementation(
      loseCommittedReply(serviceFromAggregate, serviceReplies),
    );
    vi.spyOn(aggregates, 'admitFromServiceChain').mockImplementation(
      loseCommittedReply(aggregateFromService, aggregateReplies),
    );
    vi.spyOn(aggregates, 'admitFromAggregateChain').mockImplementation(
      loseCommittedReply(aggregateFromAggregate, aggregateReplies),
    );
    const parent = {
      commandName: 'dispatchWork',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_delivery',
        expiresAt: -2,
        aggregateId: 'acc_destination',
      }),
      origin: 'direct' as const,
    };

    const { dispatcher, origin, read, producer } = await open();
    const source = dispatcher ?? origin;
    const admission = dispatcher
      ? await dispatcher.admitDirectCommand({
          command: { ...parent, ...dispatcherV1Address },
        })
      : await origin.admitDirectCommand({
          command: {
            ...parent,
            ...accountV1Address,
            aggregateId: 'acc_source',
          },
        });
    expect(admission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() => serviceReplies.attempts.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    // The second destination is contacted even while the first acknowledgement is lost.
    await expect
      .poll(() => aggregateReplies.attempts.length, { timeout: 5000 })
      .toBeGreaterThan(0);
    const frozen = await runInDurableObject(source, readOperations);
    expect(frozen.map(row => row.operationIndex)).toEqual([0, 1]);
    const [first, second] = frozen.map(row =>
      Schema.decodeUnknownSync(Schema.fromJsonString(RecordedCommandSchema))(
        row.command,
      ),
    );
    if (first?.type !== 'service' || second?.type !== 'aggregate') {
      throw new Error('Expected frozen Service and Aggregate deliveries');
    }
    expect(first).toMatchObject({
      type: 'service',
      command: { commandName: 'createReservation', serviceVersion: 2 },
    });
    expect(second).toMatchObject({
      type: 'aggregate',
      command: { commandName: 'receiveCommand', aggregateVersion: 2 },
    });
    expect((await service.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(service);
    await expect
      .poll(() => runInDurableObject(service, readCommands), { timeout: 3000 })
      .toEqual([]);
    await evictDurableObject(service);
    await evictDurableObject(source);
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    serviceReplies.lose = false;
    await runInDurableObject(source, (instance: ISourceChain) =>
      instance.onAlarm(),
    );
    await expect
      .poll(() => runInDurableObject(source, readOperations), { timeout: 5000 })
      .toEqual([frozen[1]]);
    expect((await aggregate.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(aggregate);
    await expect
      .poll(() => runInDurableObject(aggregate, readCommands), {
        timeout: 3000,
      })
      .toEqual([]);
    await evictDurableObject(aggregate);
    await evictDurableObject(source);
    aggregateReplies.lose = false;
    await runDurableObjectAlarm(source);
    await expect
      .poll(() => runInDurableObject(source, readOperations), { timeout: 5000 })
      .toEqual([]);
    expect(await runInDurableObject(service, serviceIndex)).toBe(1);
    expect(await runInDurableObject(aggregate, aggregateIndex)).toBe(1);
    const serviceCommand = (
      await service.getServiceCommand({ serviceIndex: 1 })
    ).result;
    const aggregateCommand = (
      await aggregate.getAggregateCommand({ aggregateIndex: 1 })
    ).result;
    if (
      serviceCommand._tag !== 'Success' ||
      !serviceCommand.success ||
      aggregateCommand._tag !== 'Success' ||
      !aggregateCommand.success
    ) {
      expect.fail('Expected both admitted commands in published history');
    }
    assert(serviceCommand.success.origin !== 'subscription');
    assert(aggregateCommand.success.origin !== 'subscription');
    expect(serviceCommand.success.outcome).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'reservation-create-refused' },
    });
    expect(aggregateCommand.success.outcome?._tag).toBe('Success');
    // Every attempt, including the first whose reply was lost, must match published history.
    for (const [attempts, operationIndex, command, id] of [
      [serviceReplies.attempts, 0, first.command, serviceCommand.success.id],
      [
        aggregateReplies.attempts,
        1,
        second.command,
        aggregateCommand.success.id,
      ],
    ] as const) {
      expect(attempts.length).toBeGreaterThanOrEqual(2);
      expect(attempts).toEqual(
        Array(attempts.length).fill({
          source: producer,
          command,
          result: {
            _tag: 'Success',
            success: {
              acknowledgedSourceIndex: 1,
              acknowledgedOperationIndex: operationIndex,
              destinationIndex: 1,
              id,
            },
          },
        }),
      );
    }
    const parentResult = await read(1);
    expect(parentResult.result).toMatchObject({
      _tag: 'Success',
      success: { outcome: { _tag: 'Success' } },
    });
    const child = await read(2);
    expect(child.result).toEqual({ _tag: 'Success', success: null });
    const attempts = [
      serviceReplies.attempts.length,
      aggregateReplies.attempts.length,
    ];
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(source);
    expect([
      serviceReplies.attempts.length,
      aggregateReplies.attempts.length,
    ]).toEqual(attempts);
  },
  20_000,
);

it.each(dispatchers)(
  '$name source refusal dispatches neither operation',
  async ({ open }) => {
    const parent = {
      commandName: 'dispatchWork',
      contractVersion: 1,
      origin: 'direct',
      payload: JSON.stringify({
        reservationId: 'rsv_refusal',
        expiresAt: -1,
        aggregateId: 'acc_destination',
      }),
    } as const;
    const { dispatcher, origin, read } = await open();
    const source = dispatcher ?? origin;
    const admission = dispatcher
      ? await dispatcher.admitDirectCommand({
          command: { ...parent, ...dispatcherV1Address },
        })
      : await origin.admitDirectCommand({
          command: {
            ...parent,
            ...accountV1Address,
            aggregateId: 'acc_source',
          },
        });
    expect(admission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const retained = await read(1);
    expect(retained.result).toMatchObject({
      _tag: 'Success',
      success: {
        outcome: {
          _tag: 'Failure',
          failure: { code: 'dispatch-work-refused' },
        },
      },
    });
    expect(await runInDurableObject(source, readOperations)).toEqual([]);
    expect(
      await runInDurableObject(serviceChain('reservations'), serviceIndex),
    ).toBe(0);
    expect(
      await runInDurableObject(
        await openAccount('acc_destination'),
        aggregateIndex,
      ),
    ).toBe(0);
  },
  20_000,
);

const invalidInput = 'aggregate-chain-command-invalid';
const observation = {
  _tag: 'Success',
  success: null,
  recordedAt: new Date(1000).toISOString(),
};

it.each([
  { field: 'caller ID', changed: { id: 'cmd_untrusted' } },
  { field: 'missing position', changed: { pushIndex: undefined } },
  { field: 'zero position', changed: { pushIndex: 0 } },
  { field: 'unsafe position', changed: { pushIndex: 2 ** 53 } },
  { field: 'null Node', changed: { nodeId: null } },
  { field: 'null Session', changed: { sessionName: null } },
  { field: 'missing Session ID', changed: { sessionId: undefined } },
  { field: 'zero Session index', changed: { sessionIndex: 0 } },
  { field: 'Agent fields', changed: { agentName: 'background' } },
  { field: 'forged origin', changed: { origin: 'direct' } },
  {
    field: 'continuation origin',
    changed: {
      origin: 'continuation',
      sourceIndex: 1,
      operationIndex: 0,
    },
  },
  { field: 'external outcome', changed: { externalOutcome: observation } },
  { field: 'aggregateId', changed: { aggregateId: 'acc_other' } },
  { field: 'aggregateName', changed: { aggregateName: 'other' } },
  {
    field: 'unknown Actor',
    code: 'command-admission-grant-invalid',
    changed: { actorName: 'reader' },
  },
  {
    field: 'unknown Actor version',
    code: 'command-admission-grant-invalid',
    changed: { actorVersion: 2 },
  },
  {
    field: 'unknown contract',
    code: 'command-admission-grant-invalid',
    changed: { commandName: 'unregistered' },
  },
  {
    field: 'contract version',
    code: 'command-admission-grant-invalid',
    changed: { contractVersion: 2 },
  },
  { field: 'malformed JSON', changed: { payload: '{' } },
  {
    field: 'excess payload',
    changed: {
      actorName: 'failure',
      commandName: 'recordActorNote',
      payload: '{"note":"valid","extra":true}',
    },
  },
  {
    field: 'missing payload field',
    changed: {
      actorName: 'failure',
      commandName: 'recordActorNote',
      payload: '{}',
    },
  },
  {
    field: 'Actor grant',
    changed: { actorName: 'failure' },
    code: 'command-admission-grant-invalid',
  },
  {
    field: 'missing claim',
    changed: { claims: { userId: 'one' } },
    code: 'command-claims-unsupported',
  },
  {
    field: 'excess claim',
    changed: { claims: { ...binding.claims, extra: true } },
    code: 'command-claims-unsupported',
  },
  {
    field: 'bound claim',
    changed: { claims: { ...binding.claims, aggregateId: 'acc_other' } },
    code: 'aggregate-command-scope-mismatch',
  },
  {
    field: 'gap',
    changed: { pushIndex: 2 },
    code: 'node-admission-index-mismatch',
  },
])(
  'refuses a fresh Node push with invalid $field',
  async ({ changed, code = invalidInput }) => {
    const chain = await openAccount(receive.aggregateId);
    const before = await runInDurableObject(chain, readAdmission);
    // Exercise the public RPC decoder with unknown wire input.
    const rejected = await Reflect.apply(chain.admitFromAggregateNode, chain, [
      { commands: [{ ...push, ...changed }] },
    ]);
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  },
);

it('refuses an oversized Node page before advancing the producer', async () => {
  const chain = await openAccount(receive.aggregateId);
  const before = await runInDurableObject(chain, readAdmission);
  const commands = Array.from({ length: 65 }, (_, i) => ({
    ...push,
    sessionIndex: i + 1,
    pushIndex: i + 1,
  }));
  const rejected = await chain.admitFromAggregateNode({ commands });
  expect(rejected.result).toMatchObject({
    failure: { code: 'aggregate-admission-batch-too-large' },
  });
  expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
});

it.each([
  { field: 'source.systemId', source: { systemId: 'sys_other' } },
  { field: 'source.aggregateName', source: { aggregateName: 'other' } },
  { field: 'source.aggregateId', source: { aggregateId: 'acc_other' } },
  { field: 'command.aggregateName', command: { aggregateName: 'other' } },
  { field: 'command.aggregateId', command: { aggregateId: 'acc_other' } },
  { field: 'command.agentName', command: { agentName: 'other' } },
  { field: 'grant', code: 'command-admission-grant-invalid' },
])(
  'refuses a mismatched Aggregate Agent $field',
  async ({ source, command, code = 'aggregate-producer-binding-invalid' }) => {
    const chain = await openAccount(receive.aggregateId);
    const agent = { agentName: 'background', agentVersion: 1 };
    expect((await chain.activateAgentVersion(agent)).result._tag).toBe(
      'Success',
    );
    const before = await runInDurableObject(chain, readAdmission);
    const rejected = await chain.admitFromAggregateAgentNode({
      source: {
        systemId: getInstanceSystemId(),
        aggregateName: 'account',
        aggregateId: receive.aggregateId,
        agentName: agent.agentName,
        ...source,
      },
      pushIndex: 1,
      command: { ...receive, ...agent, ...command },
    });
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  },
);

it.each([
  {
    field: 'System',
    source: { systemId: 'sys_other' },
    code: 'aggregate-producer-binding-invalid',
  },
  {
    field: 'aggregateName',
    command: { aggregateName: 'other' },
    code: 'aggregate-command-owner-mismatch',
  },
  {
    field: 'aggregateId',
    command: { aggregateId: 'acc_other' },
    code: 'aggregate-command-owner-mismatch',
  },
])(
  'checks the recorded $field before assigning an Aggregate position',
  async ({ source, command, code }) => {
    const chain = await openAccount(receive.aggregateId);
    const before = await runInDurableObject(chain, readAdmission);
    const rejected = await chain.admitFromServiceChain({
      source: {
        systemId: getInstanceSystemId(),
        serviceName: 'dispatcher',
        ...source,
      },
      position: { sourceIndex: 8, operationIndex: 3 },
      command: { ...receive, ...command },
    });
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
  },
);

it.each([
  ['payload', { payload: '{"changed":true}' }, 'node-admission-conflict'],
  ['contract name', { commandName: 'other' }, 'node-admission-conflict'],
  ['contract version', { contractVersion: 2 }, 'node-admission-conflict'],
  ['Session ID', { sessionId: 'sesn_changed' }, 'node-admission-conflict'],
  ['Session index', { sessionIndex: 2 }, 'node-admission-conflict'],
  ['gap', { pushIndex: 3 }, 'node-admission-index-mismatch'],
  [
    'Actor version',
    { pushIndex: 2, actorVersion: 2 },
    'node-admission-identity-mismatch',
  ],
  [
    'claims',
    {
      pushIndex: 2,
      claims: { ...binding.claims, identity: { userId: 'two' } },
    },
    'node-admission-identity-mismatch',
  ],
  [
    'aggregate name',
    { aggregateName: 'other' },
    'aggregate-command-scope-mismatch',
  ],
  [
    'aggregate ID',
    { aggregateId: 'acc_other' },
    'aggregate-command-scope-mismatch',
  ],
  [
    'missing contract',
    { pushIndex: 2, commandName: 'unknown' },
    'command-admission-grant-invalid',
  ],
  [
    'wrong grant',
    { pushIndex: 2, contractVersion: 2 },
    'command-admission-grant-invalid',
  ],
] as const)(
  'rolls back the first push if the second has a conflicting %s',
  async (_field, changed, code) => {
    await runInDurableObject(
      await openAccount(receive.aggregateId),
      async instance => {
        const before = readAdmission(instance);
        const entries = [
          { command: push, registered },
          { command: { ...push, ...changed }, registered },
        ];
        const failed = await config.managedRuntime.runPromise(
          admitFromAggregateNodeTx(instance.db, {
            key: instance.key,
            entries,
          }).pipe(Effect.exit),
        );
        expect(Exit.findError(failed)).toMatchObject({ success: { code } });
        expect(readAdmission(instance)).toEqual(before);
      },
    );
  },
);

it.each([null, 'cmd_account_wrong'])(
  'rejects a retained push with checkpoint id %s',
  async lastCommandId => {
    await runInDurableObject(
      await openAccount(receive.aggregateId),
      async instance => {
        const { db, key, schema } = instance;
        const entries = [{ command: push, registered }];
        const admission = admitFromAggregateNodeTx(db, { key, entries });
        await config.managedRuntime.runPromise(admission);
        db.update(schema.nodeProducers).set({ lastCommandId }).run();
        const before = readAdmission(instance);
        await expect(
          config.managedRuntime.runPromise(admission),
        ).rejects.toMatchObject({ code: 'node-admission-checkpoint-invalid' });
        expect(readAdmission(instance)).toEqual(before);
      },
    );
  },
);

it('keeps independent producer checkpoints after compaction', async () => {
  await runInDurableObject(
    await openAccount(receive.aggregateId),
    async (instance, { storage }) => {
      const { db, key, schema } = instance;
      expect(readAdmission(instance).progress).toMatchObject({
        admittedThroughIndex: 0,
        finalizedThroughIndex: 0,
      });
      const entries = [
        push,
        { ...push, sessionIndex: 2, pushIndex: 2 },
        { ...push, nodeId: 'node_other', sessionId: 'sesn_other' as const },
      ].map(command => ({ command, registered }));
      const admission = admitFromAggregateNodeTx(db, { key, entries });
      const [first, second, other] =
        await config.managedRuntime.runPromise(admission);
      expect([first, second, other]).toEqual(
        Array(3).fill({
          _tag: 'Admitted',
          id: expect.stringMatching(/^cmd_account_/),
        }),
      );
      expect(other).not.toEqual(first);
      expect(other).not.toEqual(second);
      expect(await config.managedRuntime.runPromise(admission)).toEqual([
        { _tag: 'AlreadyAdmitted' },
        second,
        other,
      ]);
      const { nodes, progress } = readAdmission(instance);
      expect(progress).toMatchObject({
        admittedThroughIndex: 3,
        finalizedThroughIndex: 0,
      });
      expect(nodes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ nodeId: push.nodeId, lastPushIndex: 2 }),
          expect.objectContaining({ nodeId: 'node_other', lastPushIndex: 1 }),
        ]),
      );
      db.transaction(tx => {
        tx.update(schema.commandProgress)
          .set({ finalizedThroughIndex: 3 })
          .run();
        tx.insert(schema.replaySubscribers)
          .values({
            aggregateVersion: 1,
            initializationThroughIndex: 0,
            acknowledgedAggregateIndex: 3,
          })
          .onConflictDoNothing()
          .run();
        tx.update(schema.replaySubscribers)
          .set({ pendingBranchFloor: null, acknowledgedAggregateIndex: 3 })
          .run();
        compactAggregateHistory(tx, [1]);
      });
      expect(readAdmission(instance)).toMatchObject({
        nodes,
        progress: { compactedThroughIndex: 3 },
        commands: [],
      });
      await storage.deleteAlarm();
    },
  );
});

it('proves an ungranted Aggregate operation only for the addressed producer', async () => {
  const chain = await openAccount(receive.aggregateId);
  const systemId = getInstanceSystemId();
  const source = { systemId, serviceName: 'dispatcher' };
  const delivery = {
    source,
    position: { sourceIndex: 7, operationIndex: 3 },
    command: {
      ...receive,
      commandName: 'recordActorNote',
      payload: JSON.stringify({ note: 'ungranted operation' }),
    },
  };
  const before = await runInDurableObject(chain, readAdmission);
  expect(
    (
      await chain.admitFromServiceChain({
        ...delivery,
        source: { ...source, systemId: 'other' },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-producer-binding-invalid' },
  });
  expect((await chain.admitFromServiceChain(delivery)).result).toEqual({
    _tag: 'Success',
    success: {
      _tag: 'AdmissionRefused',
      destination: {
        systemId,
        aggregateName: 'account',
        aggregateId: receive.aggregateId,
      },
      source: JSON.stringify([systemId, 'dispatcher']),
      position: delivery.position,
      command: delivery.command,
      diagnostic: 'command-admission-grant-invalid',
    },
  });
  expect(await runInDurableObject(chain, readAdmission)).toEqual(before);
});

it('keeps the last recorded assignment reusable at Aggregate capacity', async () => {
  await runInDurableObject(
    await openAccount(receive.aggregateId),
    async (instance, { storage }) => {
      const { db, key, repoAlarms } = instance;
      const command = receive;
      const source = serviceCommandProducer.address({
        systemId: key.systemId,
        serviceName: 'dispatcher',
      });
      const delivery = {
        key,
        command,
        source,
        commitWithRecovery: repoAlarms.commitWithRecovery,
      };
      for (let index = 1; index <= 64; index += 1) {
        await config.managedRuntime.runPromise(
          admitRecordedAggregateCommand(
            db,
            {
              ...delivery,
              position: { sourceIndex: index * 2, operationIndex: 3 },
            },
            registered,
          ),
        );
      }
      const before = readAdmission(instance);
      const position = { sourceIndex: 128, operationIndex: 3 };
      expect(before.recorded).toEqual([
        { source, ...position, destinationIndex: 64 },
      ]);
      expect(before.progress?.admittedThroughIndex).toBe(64);
      const retry = await config.managedRuntime.runPromise(
        admitRecordedAggregateCommand(db, { ...delivery, position }, undefined),
      );
      expect(retry).toEqual({
        acknowledgedSourceIndex: 128,
        acknowledgedOperationIndex: 3,
        destinationIndex: 64,
        id: before.commands.at(-1)?.id,
      });
      for (const [changed, code] of [
        [
          { sourceIndex: 126, operationIndex: 4 },
          'recorded-command-position-stale',
        ],
        [
          { sourceIndex: 128, operationIndex: 2 },
          'recorded-command-position-stale',
        ],
        [
          { sourceIndex: 128, operationIndex: 4 },
          'aggregate-admission-backlog-full',
        ],
      ] as const) {
        await expect(
          config.managedRuntime.runPromise(
            admitRecordedAggregateCommand(
              db,
              { ...delivery, position: changed },
              registered,
            ),
          ),
        ).rejects.toMatchObject({ code });
        expect(readAdmission(instance)).toEqual(before);
      }
      await storage.deleteAlarm();
    },
  );
});

it.each([
  { field: 'aggregateName', changed: { aggregateName: 'other' } },
  { field: 'aggregateId', changed: { aggregateId: 'acc_other' } },
  { field: 'aggregateVersion', changed: { aggregateVersion: 2 } },
  { field: 'commandName', changed: { commandName: 'other' } },
  { field: 'contractVersion', changed: { contractVersion: 2 } },
  { field: 'payload', changed: { payload: '{"changed":true}' } },
])('refuses a recorded retry with different $field', async ({ changed }) => {
  const chain = await openAccount(receive.aggregateId);
  const command = receive;
  const delivery = {
    source: { systemId: getInstanceSystemId(), serviceName: 'dispatcher' },
    position: { sourceIndex: 8, operationIndex: 3 },
  };
  const admitted = await chain.admitFromServiceChain({ ...delivery, command });
  expect(admitted.result).toEqual({
    _tag: 'Success',
    success: {
      acknowledgedSourceIndex: 8,
      acknowledgedOperationIndex: 3,
      destinationIndex: 1,
      id: expect.stringMatching(/^cmd_account_/u),
    },
  });
  const admission = (instance: AggregateChain) => ({
    position: aggregateIndex(instance),
    recorded: instance.db
      .select()
      .from(instance.schema.recordedCommandCheckpoints)
      .all(),
  });
  const before = await runInDurableObject(chain, admission);
  const retry = await chain.admitFromServiceChain({
    ...delivery,
    command: { ...command, ...changed },
  });
  expect(retry.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-recorded-command-conflict' },
  });
  expect(await runInDurableObject(chain, admission)).toEqual(before);
});

it('rejects a changed Service continuation operation before writing the confirmation', async () => {
  const source = serviceChain('dispatcher');
  const key = { systemId: getInstanceSystemId(), ...dispatcherV1Address };
  const repo = await Effect.runPromise(getServiceVersionRepo({ key }));
  await source.awaitStartup();
  // Drain the parent once and hold the admitted child before automatic execution.
  const tick = ServiceChain.prototype.onAlarm;
  const alarms = vi
    .spyOn(ServiceChain.prototype, 'onAlarm')
    .mockResolvedValue(undefined);
  const submission = await source.admitDirectCommand({
    command: {
      ...dispatcherV1Address,
      commandName: 'dispatchWithContinuation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_one', expiresAt: 10 }),
      origin: 'direct',
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await runInDurableObject(source, instance => tick.call(instance));
  await expect.poll(() => runInDurableObject(source, serviceIndex)).toBe(2);
  const pending = (await source.getServiceCommand({ serviceIndex: 2 })).result;
  if (
    pending._tag !== 'Success' ||
    pending.success?.origin !== 'continuation' ||
    !('declaration' in pending.success)
  ) {
    expect.fail('Missing continuation');
  }
  expect(pending.success.outcome).toBeNull();
  const worker = env[getOwnerReleaseBindingName(key)]!;
  const deliver: IOriginalDeliveryWorker['deliverServiceCommands'] =
    Reflect.get(worker, 'deliverServiceCommands');
  const reply = await deliver(key, [{ ...pending.success, operationIndex: 1 }]);
  expect(
    await repo.getRepoTableRows({
      tableName: getTableName(confirmationV1.drizzleSchema),
    }),
  ).toMatchObject({ result: { success: { rows: [] } } });
  expect(
    await repo.getRepoTableRows({ tableName: 'materializationHead' }),
  ).toMatchObject({
    result: { success: { rows: [{ serviceIndex: 1 }] } },
  });
  expect(reply.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-command-identity-mismatch' },
  });
  // Hold a valid delivery between checking the head and reading the admitted
  // input. A concurrent original can finalize the Chain position in that gap.
  const readAdmitted = ServiceChain.prototype.getServiceCommand;
  const finishRead = Promise.withResolvers<void>();
  using reads = vi
    .spyOn(ServiceChain.prototype, 'getServiceCommand')
    .mockImplementationOnce(async function (this: ServiceChain, props) {
      await finishRead.promise;
      return readAdmitted.call(this, props);
    });
  const racing = deliver(key, [pending.success]);
  try {
    await expect.poll(() => reads.mock.calls.length).toBe(1);
    const original = await source.executeCommand({ serviceIndex: 2 });
    if (original.result._tag !== 'Success') {
      expect.fail('Expected original continuation');
    }
    expect(original.result.success).toMatchObject({
      operations: [{ resourceId: 'cnf_rsv_one' }],
      operationIndex: 0,
      sourceIndex: 1,
    });
    finishRead.resolve();
    expect((await racing).result).toMatchObject({
      _tag: 'Success',
      success: [original.result.success],
    });
  } finally {
    finishRead.resolve();
    alarms.mockRestore();
  }
});

it('rejects a changed Aggregate continuation parent before advancing the materialization head', async () => {
  const source = await openAccount('acc_probe');
  const key = {
    systemId: getInstanceSystemId(),
    ...accountV1Address,
    aggregateId: 'acc_probe',
  };
  const repo = await Effect.runPromise(getAggregateVersionRepo({ key }));
  // Drain the parent once and hold the admitted child before automatic execution.
  const tick = AggregateChain.prototype.onAlarm;
  const alarms = vi
    .spyOn(AggregateChain.prototype, 'onAlarm')
    .mockResolvedValue(undefined);
  const baseCommand = {
    ...accountV1Address,
    aggregateId: 'acc_probe',
    contractVersion: 1,
    origin: 'direct',
  } as const;
  expect(
    (
      await source.admitDirectCommand({
        command: {
          ...baseCommand,
          commandName: 'receiveCommand',
          payload: '{}',
        },
      })
    ).result._tag,
  ).toBe('Success');
  const submission = await source.admitDirectCommand({
    command: {
      ...baseCommand,
      commandName: 'dispatchWithContinuation',
      payload: JSON.stringify({ reservationId: 'rsv_one' }),
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await runInDurableObject(source, instance => tick.call(instance));
  await expect.poll(() => runInDurableObject(source, aggregateIndex)).toBe(3);
  const pending = (await source.getAggregateCommand({ aggregateIndex: 3 }))
    .result;
  if (
    pending._tag !== 'Success' ||
    pending.success?.origin !== 'continuation' ||
    !('declaration' in pending.success)
  ) {
    expect.fail('Missing continuation');
  }
  expect(pending.success.outcome).toBeNull();
  const reply = await repo.deliverCommands([
    { ...pending.success, sourceIndex: 1 },
  ]);
  expect(
    await repo.getRepoTableRows({ tableName: 'materializationHead' }),
  ).toMatchObject({
    result: { success: { rows: [{ aggregateIndex: 2 }] } },
  });
  expect(reply.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-command-identity-mismatch' },
  });
  alarms.mockRestore();
  const original = await source.executeCommand({ aggregateIndex: 3 });
  if (original.result._tag !== 'Success') {
    expect.fail('Expected original continuation');
  }
  expect(original.result.success).toMatchObject({
    operationIndex: 0,
    sourceIndex: 2,
  });
  expect((await repo.deliverCommands([pending.success])).result).toMatchObject({
    _tag: 'Success',
    success: [original.result.success],
  });
});
