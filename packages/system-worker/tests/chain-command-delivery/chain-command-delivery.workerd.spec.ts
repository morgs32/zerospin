import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { emptyTelemetryBatch, type ILogRecord } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { asc, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { AggregateActorChain } from '../../src/AggregateActorChain/AggregateActorChain.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { admitFromAggregateNodeTx } from '../../src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts';
import { admitRecordedAggregateCommand } from '../../src/AggregateChain/admitRecordedAggregateCommand.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { compactAggregateHistory } from '../../src/AggregateChain/compactAggregateHistory.ts';
import {
  aggregateCommandProducer,
  serviceCommandProducer,
} from '../../src/commandOperations/recordedCommandProducer.ts';
import {
  getAggregateVersionArchive,
  getAggregateVersionChain,
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { WorkerTelemetryLive } from '../../src/repoServices/WorkerTelemetryLive.ts';
import { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { WorkerTelemetry } from '../../src/WorkerTelemetry/WorkerTelemetry.ts';

import { accountV1 } from './accountV1.ts';
import { dispatcherV1 } from './dispatcherV1.ts';
import { offsetPayloadBuildPrefix } from './dispatchServiceWithContinuationV1.ts';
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
  return chain.db.select().from(table).orderBy(asc(table.operationIndex)).all();
}

async function readOffsetPayloadBuilds() {
  const records = await env.BUCKET.list({ prefix: offsetPayloadBuildPrefix });
  return Promise.all(
    records.objects.map(async ({ key }) => {
      const record = await env.BUCKET.get(key);
      if (record === null) {
        throw new Error('Missing dispatcher mapper observation');
      }
      return Number(await record.text());
    }),
  );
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
  kind: 'actor',
  sessionId: 'sesn_writer',
  sessionIndex: 1,
  pushIndex: 1,
} as const;

it('rejects a registered operation without the exact destination System grant', () => {
  const spec = structuredClone(registered);
  const grants =
    spec.services.reservations!.actorVersions.system![2]!.contracts;
  expect(Reflect.deleteProperty(grants, 'confirmReservation')).toBe(true);
  expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
    'destination System grant',
  );
});

it('retains direct Actor facts with a fresh ID for each invocation and no producer', async () => {
  const chain = await openAccount(receive.aggregateId);
  const command = {
    ...receive,
    kind: 'actor',
    origin: 'direct',
    actorName: 'viewer',
    actorVersion: 1,
    claims: { identity: { userId: 'one' }, claims: {} },
  } as const;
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
            kind: 'actor',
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
  const command = { ...receive, origin: 'system' };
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

it('delivers a recorded command to another release of the same Aggregate', async () => {
  const chain = await openAccount('acc_self');
  const submission = await chain.admitDirectCommand({
    command: {
      commandName: 'dispatchWork',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_self',
        expiresAt: 60000,
        aggregateId: 'acc_self',
      }),
      kind: 'actor',
      origin: 'system',
      actorName: 'system',
      actorVersion: 1,
      ...accountV1Address,
      aggregateId: 'acc_self',
    },
  });
  expect(submission.result._tag).toBe('Success');
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() => runInDurableObject(chain, aggregateIndex), { timeout: 5000 })
    .toBeGreaterThanOrEqual(2);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'receiveCommand',
      aggregateVersion: 2,
      outcome: { _tag: 'Success' },
    },
  });
}, 20_000);

it.each([
  {
    scenario: 'destination Success',
    expiresAt: 60000,
    expected: 'Success',
    commandName: 'completeReservation',
    fields: { confirmation: 60001 },
  },
  {
    scenario: 'destination Failure',
    expiresAt: -2,
    expected: 'Failure',
    commandName: 'recordReservationRefusal',
    fields: { failureCode: 'reservation-confirm-refused' },
  },
  {
    scenario: 'a schema-invalid mapper result',
    expiresAt: 60_001,
    expected: 'Success',
    commandName: 'completeReservation',
    mapperFailureCode: 'encode-command-payload-failed',
  },
])(
  'admits one Service continuation after $scenario',
  async ({ expiresAt, expected, commandName, fields, mapperFailureCode }) => {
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
        kind: 'actor',
        origin: 'system',
        actorName: 'system',
        actorVersion: 1,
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
      .toMatchObject([{ destinationOutcome: expect.any(String) }]);
    const [retained] = await runInDurableObject(source, readOperations);
    if (retained?.destinationOutcome == null) {
      expect.fail('Pending operation has no destination outcome');
    }
    const recorded = Schema.decodeUnknownSync(
      Schema.fromJsonString(CommandOutcomeSchema),
    )(retained.destinationOutcome);
    const destinationHistory = await Effect.runPromise(
      getServiceVersionChain({
        key: {
          systemId: getInstanceSystemId(),
          serviceName: 'reservations',
          serviceVersion: 2,
        },
      }),
    );
    expect(recorded._tag).toBe(expected);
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
          kind: 'actor',
          actorName: 'system',
          origin: 'recorded',
          actorVersion: 2,
          serviceIndex: 1,
        },
      });
    expect(await runInDurableObject(source, serviceIndex)).toBe(1);
    const frozen = Schema.decodeUnknownSync(
      Schema.fromJsonString(RecordedCommandSchema),
    )(retained.command);
    expect(frozen.continuation).not.toHaveProperty('id');
    if (mapperFailureCode !== undefined) {
      await expect
        .poll(() =>
          runInDurableObject(source, chain =>
            JSON.parse(readOperations(chain)[0]?.continuationFailure ?? 'null'),
          ),
        )
        .toMatchObject({
          commandName,
          contractVersion: 1,
          payload: null,
          failure: { code: mapperFailureCode },
        });
      expect(await readOffsetPayloadBuilds()).toEqual([expiresAt]);
    }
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
        kind: 'continuation',
        origin: 'command',
        branch: expected === 'Success' ? 'onSuccess' : 'onFailure',
        sourceIndex: 1,
        serviceIndex: 2,
        declaration: { commandName: 'dispatchWithContinuation' },
        commandName,
        contractVersion: 1,
        serviceVersion: 1,
        outcome: {
          ...(mapperFailureCode === undefined
            ? { _tag: 'Success' }
            : { _tag: 'Failure', failure: { code: mapperFailureCode } }),
          finalizedAt: expect.any(Date),
        },
      },
    });
    // Neither the System dispatch, its recorded child, nor its continuation is private.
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
    if (mapperFailureCode === undefined) {
      if (continuation.success.payload === null) {
        expect.fail('Expected an encoded continuation payload');
      }
      expect(JSON.parse(continuation.success.payload)).toEqual({
        reservationId,
        expiresAt,
        ...fields,
      });
    } else {
      expect(continuation.success.payload).toBeNull();
      const archive = await Effect.runPromise(
        getServiceVersionArchive({
          key: {
            systemId: getInstanceSystemId(),
            ...dispatcherV1Address,
            firstServiceIndex: 1,
          },
        }),
      );
      await expect
        .poll(() => archive.getRepoTableRows({ tableName: 'commands' }))
        .toMatchObject({
          result: {
            _tag: 'Success',
            success: {
              rows: expect.arrayContaining([
                expect.objectContaining({
                  serviceIndex: 2,
                  id: continuation.success.id,
                  payload: null,
                  operations: '[]',
                }),
              ]),
            },
          },
        });
    }
    expect(
      (await destination.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { id: expect.stringMatching(/^cmd_reservations_/u) },
    });
    await runInDurableObject(source, instance => instance.onAlarm());
    expect(observed).toEqual([1]);
    if (mapperFailureCode !== undefined) {
      expect(await readOffsetPayloadBuilds()).toEqual([expiresAt]);
    }
    expect(await runInDurableObject(source, serviceIndex)).toBe(2);
    expect(await runInDurableObject(source, readOperations)).toEqual([]);
    expect(await runInDurableObject(destination, serviceIndex)).toBe(1);
  },
  20_000,
);

it.each([
  { commandName: 'completeReservation', fields: { confirmation: 1 } },
  {
    commandName: 'recordReservationRefusal',
    fields: { failureCode: 'refused' },
  },
])(
  'forbids direct invocation of $commandName with valid input',
  async ({ commandName, fields }) => {
    const source = serviceChain('dispatcher');
    const forbidden = await source.admitDirectCommand({
      command: {
        commandName,
        contractVersion: 1,
        kind: 'actor',
        origin: 'system',
        actorName: 'system',
        actorVersion: 1,
        ...dispatcherV1Address,
        payload: JSON.stringify({
          reservationId: 'rsv_forbidden',
          expiresAt: 10,
          ...fields,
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

it('rejects a caller-supplied continuation payload', async () => {
  const operation =
    dispatcherV1.actors.system.contracts.dispatchWithContinuation.operations
      .reserve;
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
    scenario: 'program refusal with its valid payload',
    reservationId: 'rsv_aggregate_failure',
    failureCode: 'aggregate-continuation-refused',
  },
  {
    scenario: 'mapper failure with SQL NULL',
    reservationId: 'rsv_throw_in_mapper',
    failureCode: 'command-continuation-payload-builder-failed',
  },
])(
  'retains Aggregate continuation $scenario',
  async ({ reservationId, failureCode }) => {
    const source = await openAccount('acc_failure');
    const destination = serviceChain('reservations');
    const submission = await source.admitDirectCommand({
      command: {
        commandName: 'dispatchWithContinuation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId }),
        kind: 'actor',
        origin: 'system',
        actorName: 'system',
        actorVersion: 1,
        ...accountV1Address,
        aggregateId: 'acc_failure',
      },
    });
    expect(submission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() => runInDurableObject(destination, serviceIndex))
      .toBe(1);
    expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect.poll(() => runInDurableObject(source, aggregateIndex)).toBe(2);
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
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
    expect(childId).toMatch(/^cmd_account_/u);
    expect(
      (await destination.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: expect.stringMatching(/^cmd_reservations_/u),
        outcome: { _tag: 'Success' },
      },
    });
    const payload =
      failureCode === 'aggregate-continuation-refused'
        ? JSON.stringify({ reservationId })
        : null;
    expect(child).toMatchObject({
      _tag: 'Success',
      success: {
        commandName: 'completeAggregateReservation',
        contractVersion: 1,
        aggregateVersion: 1,
        payload,
        outcome: {
          _tag: 'Failure',
          failure: { code: failureCode },
          finalizedAt: expect.any(Date),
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
  },
  20_000,
);

// 1. Pause two submissions after validation. 2. Admit and compact a competing push.
// 3. Resolve the exact retry and roll back the conflicting page. 4. Leave a defect pending.
it('resolves concurrent retries across compaction and leaves an execution defect pending', async () => {
  const source = await openAccount('acc_actor_failure');
  const actorCommand = {
    commandName: 'failActorCommand',
    contractVersion: 1,
    payload: JSON.stringify({ note: 'aggregate failure' }),
    ...accountV1Address,
    aggregateId: 'acc_actor_failure',
    kind: 'actor' as const,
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
  const defect = {
    ...actorCommand,
    payload: JSON.stringify({ note: 'throw' }),
    sessionIndex: 2,
    pushIndex: 2,
  };
  expect(
    (
      await source.admitFromAggregateNode({
        commands: [actorCommand, defect],
      })
    ).result,
  ).toEqual({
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
  expect((await source.executeCommandsThrough(2)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-original-execution-defect' },
  });
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: expect.stringMatching(/^cmd_account_/), outcome: null },
  });
}, 20_000);

it('keeps an Aggregate operation pending when the destination receives a different address', async () => {
  const source = await openAccount('acc_admission_handler');
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromAggregateChain;
  let replied = false;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, props) {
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
      kind: 'actor',
      origin: 'system',
      actorName: 'system',
      actorVersion: 1,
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
    { aggregateIndex: 1, operationIndex: 0, destinationOutcome: null },
  ]);
  expect(await runInDurableObject(source, aggregateIndex)).toBe(1);
  expect(
    await runInDurableObject(serviceChain('reservations'), serviceIndex),
  ).toBe(0);
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });
}, 20_000);

it('logs and consumes a final Service admission refusal without running the continuation', async () => {
  const source = serviceChain('dispatcher');
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromServiceChain;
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
      kind: 'actor',
      origin: 'system',
      actorName: 'system',
      actorVersion: 1,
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
  expect(await runInDurableObject(source, readOperations)).toEqual([]);
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  await runDurableObjectAlarm(source);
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
      kind: 'actor',
      origin: 'system',
      actorName: 'system',
      actorVersion: 1,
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

it('orders Service admissions through outcome retention while other destinations and rolled-back continuations progress independently', async () => {
  const source = serviceChain('dispatcher');
  const destination = serviceChain('reservations');
  const other = await openAccount('acc_destination');
  const serviceAdmission = ServiceChain.prototype.admitFromServiceChain;
  const attempts: number[] = [];
  let loseReply = true;
  vi.spyOn(ServiceChain.prototype, 'admitFromServiceChain').mockImplementation(
    async function (this: ServiceChain, props) {
      attempts.push(props.position.sourceIndex);
      const reply = await serviceAdmission.call(this, props);
      if (loseReply && props.position.sourceIndex === 1) {
        throw new Error('Lost admission reply after commit');
      }
      return reply;
    },
  );
  for (const [commandName, payload] of [
    ['dispatchWithContinuation', { reservationId: 'rsv_first', expiresAt: -2 }],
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
        kind: 'actor',
        origin: 'system',
        actorName: 'system',
        actorVersion: 1,
        ...dispatcherV1Address,
        contractVersion: 1,
        commandName,
        payload: JSON.stringify(payload),
      },
    });
    expect(result.result._tag).toBe('Success');
  }
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await runDurableObjectAlarm(source);
  // The first admission commits even though the dispatcher loses its reply.
  await expect
    .poll(() => runInDurableObject(destination, serviceIndex))
    .toBe(1);
  await runDurableObjectAlarm(source);
  await expect.poll(() => runInDurableObject(other, aggregateIndex)).toBe(1);
  expect(attempts).toEqual([1]);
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
  loseReply = false;
  await runDurableObjectAlarm(source);
  await expect
    .poll(() => runInDurableObject(source, readOperations))
    .toMatchObject([
      { serviceIndex: 1, destinationOutcome: expect.any(String) },
    ]);
  expect(attempts).toEqual([1, 1, 2]);
  expect(
    await runInDurableObject(destination, ({ db, schema }) =>
      db.select().from(schema.recordedCommandCheckpoints).all(),
    ),
  ).toMatchObject([{ sourceIndex: 2, operationIndex: 0, destinationIndex: 2 }]);
  await runInDurableObject(source, ({ db }) => {
    db.run(sql`DROP TRIGGER block_first_child`);
  });
  await evictDurableObject(source);
  await runDurableObjectAlarm(source);
  await expect
    .poll(
      async () => (await source.getServiceCommand({ serviceIndex: 3 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: { commandName: 'recordReservationRefusal' },
    });
  expect(attempts).toEqual([1, 1, 2]);
}, 20_000);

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
      kind: 'actor' as const,
      origin: 'system' as const,
      actorName: 'system' as const,
      actorVersion: 1,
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
      kind: 'actor',
      origin: 'system',
      actorName: 'system',
      actorVersion: 1,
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
  { field: 'forged origin', changed: { origin: 'system' } },
  {
    field: 'external origin',
    changed: {
      kind: 'external',
      originCommandId: 'cmd_forged',
      externalOutcome: observation,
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
    code: 'command-admission-contract-unavailable',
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
      commandName: 'failActorCommand',
      payload: '{"note":"valid","extra":true}',
    },
  },
  {
    field: 'missing payload field',
    changed: {
      actorName: 'failure',
      commandName: 'failActorCommand',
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
      command: { ...receive, kind: 'agent', ...agent, ...command },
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
    'command-admission-contract-unavailable',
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
      commandName: 'failActorCommand',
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
