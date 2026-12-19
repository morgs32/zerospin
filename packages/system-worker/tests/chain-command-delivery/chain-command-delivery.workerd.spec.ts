import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type {
  AgentAggregateSubmissionSchema,
  AggregateNodePushSchema,
  EncodedActorAggregateCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ILogRecord } from '@zerospin/logger';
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
import { afterEach, expect, it, vi } from 'vitest';

import { admitFromAggregateNodeTx } from '../../src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts';
import { admitRecordedAggregateCommand } from '../../src/AggregateChain/admitRecordedAggregateCommand.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { compactAggregateHistory } from '../../src/AggregateChain/compactAggregateHistory.ts';
import { serviceCommandProducer } from '../../src/commandOperations/recordedCommandProducer.ts';
import {
  getAggregateVersionArchive,
  getAggregateVersionChain,
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { WorkerTelemetryLive } from '../../src/repoServices/WorkerTelemetryLive.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { WorkerTelemetry } from '../../src/WorkerTelemetry/WorkerTelemetry.ts';

import { dispatcherV1, offsetPayloadBuildPrefix } from './dispatcherV1.ts';
import config, { system } from './system.ts';

type ISourceChain = ServiceChain | AggregateChain;

const registered = makeSystemSpec({ system });

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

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

it('registers an Aggregate Node before its first admitted command', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_registered/account`,
  );
  const binding = {
    nodeId: 'node_early_registration',
    aggregateVersion: 1,
    sessionName: 'reader',
    actorName: 'viewer',
    actorVersion: 1,
    claims: { aggregateId: 'acc_registered', userId: 'one' },
  };
  expect(
    (await chain.registerNode({ ...binding, nodeId: '', create: true })).result,
  ).toMatchObject({ failure: { code: 'aggregate-node-registration-invalid' } });
  expect(
    (await chain.registerNode({ ...binding, create: false })).result,
  ).toEqual({
    _tag: 'Success',
    success: false,
  });
  expect(
    (await chain.registerNode({ ...binding, create: true })).result,
  ).toEqual({
    _tag: 'Success',
    success: true,
  });
  expect(
    (await chain.registerNode({ ...binding, create: true })).result,
  ).toEqual({
    _tag: 'Success',
    success: true,
  });
  expect(
    (
      await chain.registerNode({
        ...binding,
        actorName: 'other',
        create: false,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-admission-identity-mismatch' },
  });
  expect(
    await runInDurableObject(chain, ({ db, schema }) =>
      db.select().from(schema.nodeProducers).all(),
    ),
  ).toEqual([
    {
      ...binding,
      claims: JSON.stringify(binding.claims),
      lastPushIndex: 0,
      lastCommandId: null,
    },
  ]);
  await runInDurableObject(chain, async ({ db, key }) => {
    const previous = env.ZEROSPIN_LOCAL_DEVELOPMENT;
    env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
    try {
      const command: typeof AggregateNodePushSchema.Type = {
        commandName: 'receiveCommand',
        contractVersion: 1,
        payload: '{}',
        aggregateId: key.aggregateId,
        aggregateName: key.aggregateName,
        aggregateVersion: binding.aggregateVersion,
        kind: 'actor',
        actorName: binding.actorName,
        actorVersion: binding.actorVersion,
        claims: binding.claims,
        nodeId: binding.nodeId,
        sessionName: binding.sessionName,
        pushIndex: 1,
      };
      const stale = {
        ...command,
        nodeId: 'node_stale',
      };
      const missing = await config.managedRuntime.runPromise(
        admitFromAggregateNodeTx(db, {
          entries: [{ command: stale, registered }],
          key,
        }).pipe(Effect.result),
      );
      expect(missing).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'node-producer-not-registered' },
      });
      const admitted = await config.managedRuntime.runPromise(
        admitFromAggregateNodeTx(db, {
          entries: [{ command, registered }],
          key,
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

it('delivers a recorded command to another release of the same Aggregate', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const chain = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_self/account`,
  );
  expect(
    (
      await chain.admitDirectSystemCommand({
        command: {
          commandName: 'dispatchWork',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_self',
            expiresAt: 60000,
            aggregateId: 'acc_self',
          }),
          kind: 'system',
          aggregateName: 'account',
          aggregateId: 'acc_self',
          aggregateVersion: 1,
        },
      })
    ).result._tag,
  ).toBe('Success');
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() =>
      runInDurableObject(
        chain,
        ({ db, schema }) =>
          db.select().from(schema.commandProgress).get()
            ?.admittedThroughIndex ?? 0,
      ),
    )
    .toBeGreaterThanOrEqual(2);
  expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'receiveCommand',
      aggregateVersion: 2,
      outcome: { result: { _tag: 'Success' } },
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
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    const source = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/dispatcher`,
    );
    const destination = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/reservations`,
    );
    await env.BUCKET.put('chain-delivery/destination-outcome', 'blocked');
    const reservationId = 'rsv_continuation';
    const submission = await source.admitDirectSystemCommand({
      command: {
        commandName: 'dispatchWithContinuation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId, expiresAt }),
        kind: 'system',
        serviceName: 'dispatcher',
        serviceVersion: 1,
      },
    });
    expect(submission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() =>
        runInDurableObject(
          destination,
          ({ db, schema }) =>
            db.select().from(schema.admissionPosition).get()?.lastIndex,
        ),
      )
      .toBe(1);
    await expect
      .poll(async () => {
        await runDurableObjectAlarm(source);
        return runInDurableObject(
          source,
          ({ db, schema }) =>
            db.select().from(schema.admissionPosition).get()?.lastIndex,
        );
      })
      .toBe(1);

    // Fail after child insertion to verify that the entire admission rolls back.
    await runInDurableObject(source, ({ db }) => {
      db.run(
        sql`CREATE TRIGGER fixture_command_continuation BEFORE DELETE ON commandOperationOutbox BEGIN SELECT RAISE(ABORT, 'fixture-command-continuation'); END`,
      );
    });
    await env.BUCKET.put('chain-delivery/destination-outcome', 'observe');
    await runDurableObjectAlarm(source);
    expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(
        () =>
          runInDurableObject(
            source,
            ({ db, schema }) =>
              db.select().from(schema.commandOperationOutbox).get()
                ?.destinationOutcome,
          ),
        { timeout: 3_000 },
      )
      .toEqual(expect.any(String));
    const retained = await runInDurableObject(source, ({ db, schema }) => ({
      row: db.select().from(schema.commandOperationOutbox).get(),
      admittedThrough: db.select().from(schema.admissionPosition).get()
        ?.lastIndex,
    }));
    if (retained.row?.destinationOutcome == null) {
      expect.fail('Pending operation has no destination outcome');
    }
    const recorded = Schema.decodeUnknownSync(
      Schema.fromJsonString(CommandOutcomeSchema),
    )(retained.row.destinationOutcome);
    const destinationHistory = await Effect.runPromise(
      getServiceVersionChain({
        key: {
          systemId: getInstanceSystemId(),
          serviceName: 'reservations',
          serviceVersion: 2,
        },
      }),
    );
    expect(recorded.result._tag).toBe(expected);
    await expect
      .poll(
        async () =>
          (await destinationHistory.getEvaluatedCommand({ serviceIndex: 1 }))
            .result,
      )
      .toMatchObject({ _tag: 'Success', success: { outcome: recorded } });
    expect(retained.admittedThrough).toBe(1);
    const frozen = Schema.decodeUnknownSync(
      Schema.fromJsonString(RecordedCommandSchema),
    )(retained.row.command);
    expect(frozen.continuation).not.toHaveProperty('id');
    if (mapperFailureCode !== undefined) {
      await expect
        .poll(() =>
          runInDurableObject(source, ({ db, schema }) => {
            const pending = db
              .select()
              .from(schema.commandOperationOutbox)
              .get();
            return JSON.parse(pending?.continuationFailure ?? 'null');
          }),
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
    await expect
      .poll(() =>
        runInDurableObject(
          source,
          ({ db, schema }) =>
            db.select().from(schema.admissionPosition).get()?.lastIndex,
        ),
      )
      .toBe(2);
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    const continuation = (await source.getServiceCommand({ serviceIndex: 2 }))
      .result;
    expect(continuation).toMatchObject({
      _tag: 'Success',
      success: {
        id: expect.stringMatching(/^cmd_dispatcher_/u),
        commandName,
        contractVersion: 1,
        serviceVersion: 1,
        outcome: {
          result:
            mapperFailureCode === undefined
              ? { _tag: 'Success' }
              : { _tag: 'Failure', failure: { code: mapperFailureCode } },
          finalizedAt: expect.any(Date),
        },
      },
    });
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
            serviceName: 'dispatcher',
            serviceVersion: 1,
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
    expect(
      (
        await env.BUCKET.list({
          prefix: 'chain-delivery/destination-observation/',
        })
      ).objects,
    ).toHaveLength(1);
    if (mapperFailureCode !== undefined) {
      expect(await readOffsetPayloadBuilds()).toEqual([expiresAt]);
    }
    expect(
      await runInDurableObject(source, ({ db, schema }) => ({
        admittedThrough: db.select().from(schema.admissionPosition).get()
          ?.lastIndex,
        pending: db.select().from(schema.commandOperationOutbox).all().length,
      })),
    ).toEqual({ admittedThrough: 2, pending: 0 });
    expect(
      await runInDurableObject(
        destination,
        ({ db, schema }) =>
          db.select().from(schema.admissionPosition).get()?.lastIndex,
      ),
    ).toBe(1);
    const forbidden = await source.admitDirectSystemCommand({
      command: {
        commandName,
        contractVersion: 1,
        payload: '{}',
        kind: 'system',
        serviceName: 'dispatcher',
        serviceVersion: 1,
      },
    });
    expect(forbidden.result._tag).toBe('Failure');
  },
  20_000,
);

it('rejects a caller-supplied continuation payload', async () => {
  const operation =
    dispatcherV1.system.dispatchWithContinuation.operations.reserve;
  const invalid = Reflect.apply(operation.make, undefined, [
    {
      payload: { reservationId: 'rsv_missing', expiresAt: 1 },
      continuationPayload: {},
    },
  ]);
  expect(Exit.isFailure(await Effect.runPromise(Effect.exit(invalid)))).toBe(
    true,
  );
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
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_failure/account`,
    );
    const destination = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/reservations`,
    );
    expect(
      (
        await source.admitDirectSystemCommand({
          command: {
            commandName: 'dispatchWithContinuation',
            contractVersion: 1,
            payload: JSON.stringify({ reservationId }),
            kind: 'system',
            aggregateName: 'account',
            aggregateId: 'acc_failure',
            aggregateVersion: 1,
          },
        })
      ).result._tag,
    ).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() =>
        runInDurableObject(
          destination,
          ({ db, schema }) =>
            db.select().from(schema.admissionPosition).get()?.lastIndex,
        ),
      )
      .toBe(1);
    expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(() =>
        runInDurableObject(
          source,
          ({ db, schema }) =>
            db.select().from(schema.commandProgress).get()
              ?.admittedThroughIndex,
        ),
      )
      .toBe(2);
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
    const original = (await history.getEvaluatedCommand({ aggregateIndex: 1 }))
      .result;
    if (original._tag !== 'Success' || original.success === null) {
      expect.fail('Expected the published original Aggregate command');
    }
    const operation = original.success.operations[0];
    if (operation?.operationName !== 'command') {
      expect.fail('Expected the recorded command operation');
    }
    const child = (await source.getAggregateCommand({ aggregateIndex: 2 }))
      .result;
    if (child._tag !== 'Success' || child.success === null) {
      expect.fail('Expected the admitted Aggregate continuation');
    }
    const childId = child.success.id;
    expect(
      (await destination.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: expect.stringMatching(/^cmd_reservations_/u),
        outcome: { result: { _tag: 'Success' } },
      },
    });
    const payload =
      failureCode === 'aggregate-continuation-refused'
        ? JSON.stringify({ reservationId })
        : null;
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: childId,
        commandName: 'completeAggregateReservation',
        contractVersion: 1,
        aggregateVersion: 1,
        payload,
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: failureCode },
          },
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
    expect(
      await runInDurableObject(source, ({ db, schema }) => ({
        admittedThrough: db.select().from(schema.commandProgress).get()
          ?.admittedThroughIndex,
        pending: db.select().from(schema.commandOperationOutbox).all(),
      })),
    ).toEqual({ admittedThrough: 2, pending: [] });
    expect(
      await runInDurableObject(
        destination,
        ({ db, schema }) =>
          db.select().from(schema.admissionPosition).get()?.lastIndex,
      ),
    ).toBe(1);
  },
  20_000,
);

// 1. Pause two submissions after validation. 2. Admit and compact a competing push.
// 3. Resolve the exact retry and roll back the conflicting page. 4. Leave a defect pending.
it('resolves concurrent retries across compaction and leaves an execution defect pending', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_actor_failure/account`,
  );
  const actorCommand = {
    commandName: 'failActorCommand',
    contractVersion: 1,
    payload: JSON.stringify({ note: 'aggregate failure' }),
    aggregateName: 'account',
    aggregateId: 'acc_actor_failure',
    aggregateVersion: 1,
    kind: 'actor' as const,
    actorName: 'failure',
    actorVersion: 1,
    claims: { aggregateId: 'acc_actor_failure', userId: 'one' },
    nodeId: 'node_failure',
    sessionName: 'viewer',
    pushIndex: 1,
  };
  const invalid = {
    ...actorCommand,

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
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 1 })).result,
  ).toEqual({ _tag: 'Success', success: null });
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
        result: { _tag: 'Failure', failure: { code: 'actor-command-refused' } },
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
  // 4. The next position can still be admitted independently of execution.
  const defect = {
    ...actorCommand,
    payload: JSON.stringify({ note: 'throw' }),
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

it('logs and consumes a final Aggregate admission refusal without admitting a continuation', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_admission_handler/account`,
  );
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromAggregateChain;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, props) {
    return admit.call(this, {
      ...props,
      command: { ...props.command, serviceName: 'wrong-service' },
    });
  });
  expect(
    (
      await source.admitDirectSystemCommand({
        command: {
          commandName: 'dispatchWithContinuation',
          contractVersion: 1,
          payload: JSON.stringify({ reservationId: 'rsv_admission_handler' }),
          kind: 'system',
          aggregateName: 'account',
          aggregateId: 'acc_admission_handler',
          aggregateVersion: 1,
        },
      })
    ).result._tag,
  ).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(() => refusals)
    .toMatchObject([
      {
        level: 'error',
        payload: {
          source: {
            systemId: getInstanceSystemId(),
            aggregateName: 'account',
            aggregateId: 'acc_admission_handler',
          },
          sourceIndex: 1,
          operationIndex: 0,
          destination: { serviceName: 'reservations', serviceVersion: 2 },
          destinationCommandName: 'createReservation',
          destinationContractVersion: 1,
          refusalCode: 'service-command-scope-mismatch',
        },
      },
    ]);
  expect(
    await runInDurableObject(source, ({ db, schema }) => ({
      pending: db.select().from(schema.commandOperationOutbox).all(),
      admittedThroughIndex: db.select().from(schema.commandProgress).get()
        ?.admittedThroughIndex,
    })),
  ).toEqual({ pending: [], admittedThroughIndex: 1 });
  expect(
    (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });
}, 20_000);

it('logs and consumes a final Service admission refusal without running the continuation', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/dispatcher`,
  );
  const refusals = captureAdmissionRefusals();
  const admit = ServiceChain.prototype.admitFromServiceChain;
  let attempts = 0;
  vi.spyOn(ServiceChain.prototype, 'admitFromServiceChain').mockImplementation(
    async function (this: ServiceChain, props) {
      if (this.key.serviceName !== 'reservations') {
        return admit.call(this, props);
      }
      attempts += 1;
      return admit.call(this, {
        ...props,
        command: { ...props.command, serviceName: 'wrong-service' },
      });
    },
  );
  expect(
    (
      await source.admitDirectSystemCommand({
        command: {
          commandName: 'dispatchWithContinuation',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_refused',
            expiresAt: 60000,
          }),
          kind: 'system',
          serviceName: 'dispatcher',
          serviceVersion: 1,
        },
      })
    ).result._tag,
  ).toBe('Success');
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
          refusalCode: 'service-command-scope-mismatch',
        },
      },
    ]);
  expect(
    await runInDurableObject(source, ({ db, schema }) =>
      db.select().from(schema.commandOperationOutbox).all(),
    ),
  ).toEqual([]);
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  await runDurableObjectAlarm(source);
  expect(attempts).toBe(1);
  expect(refusals).toHaveLength(1);
}, 20_000);

it('logs independent admission refusals from an Aggregate source', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_source/account`,
  );
  const refusals = captureAdmissionRefusals();
  const admitService = ServiceChain.prototype.admitFromAggregateChain;
  vi.spyOn(
    ServiceChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: ServiceChain, props) {
    return admitService.call(this, {
      ...props,
      command: { ...props.command, serviceName: 'wrong-service' },
    });
  });
  const admitAggregate = AggregateChain.prototype.admitFromAggregateChain;
  vi.spyOn(
    AggregateChain.prototype,
    'admitFromAggregateChain',
  ).mockImplementation(async function (this: AggregateChain, props) {
    return admitAggregate.call(this, {
      ...props,
      command: { ...props.command, aggregateId: 'wrong-owner' },
    });
  });
  expect(
    (
      await source.admitDirectSystemCommand({
        command: {
          commandName: 'dispatchWork',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_refused_aggregate',
            expiresAt: 60000,
            aggregateId: 'acc_destination',
          }),
          kind: 'system',
          aggregateName: 'account',
          aggregateId: 'acc_source',
          aggregateVersion: 1,
        },
      })
    ).result._tag,
  ).toBe('Success');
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
            refusalCode: 'service-command-scope-mismatch',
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
            refusalCode: 'aggregate-command-owner-mismatch',
          }),
        }),
      ]),
    );
  expect(refusals).toHaveLength(2);
  expect(
    await runInDurableObject(source, ({ db, schema }) =>
      db.select().from(schema.commandOperationOutbox).all(),
    ),
  ).toEqual([]);
}, 20_000);

it('orders Service admissions through outcome retention while other destinations and rolled-back continuations progress independently', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: registered })).result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/dispatcher`,
  );
  const destination = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const other = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_destination/account`,
  );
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
    const result = await source.admitDirectSystemCommand({
      command: {
        kind: 'system',
        serviceName: 'dispatcher',
        serviceVersion: 1,
        contractVersion: 1,
        commandName,
        payload: JSON.stringify(payload),
      },
    });
    expect(result.result._tag).toBe('Success');
  }
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await runDurableObjectAlarm(source);
  await expect.poll(() => attempts.length).toBeGreaterThan(0);
  await new Promise(resolve => setTimeout(resolve, 100));
  await runDurableObjectAlarm(source);
  await expect
    .poll(() =>
      runInDurableObject(
        other,
        ({ db, schema }) =>
          db.select().from(schema.commandProgress).get()?.admittedThroughIndex,
      ),
    )
    .toBe(1);
  expect(attempts).toEqual([1]);
  expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
    'Success',
  );
  await runDurableObjectAlarm(destination);
  await expect
    .poll(() =>
      runInDurableObject(destination, ({ db, schema }) =>
        db.select().from(schema.commands).all(),
      ),
    )
    .toEqual([]);
  await evictDurableObject(destination);
  await evictDurableObject(source);
  await runInDurableObject(source, ({ db }) => {
    db.run(
      sql`CREATE TRIGGER block_first_child BEFORE DELETE ON commandOperationOutbox WHEN OLD.serviceIndex = 1 BEGIN SELECT RAISE(ABORT, 'blocked'); END`,
    );
  });
  loseReply = false;
  await runDurableObjectAlarm(source);
  await expect
    .poll(() =>
      runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.commandOperationOutbox).all(),
      ),
    )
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

it.each(['ServiceChain', 'AggregateChain'] as const)(
  '%s retries frozen deliveries using producer coverage after receiver pruning and eviction',
  async sourceName => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    const serviceSource = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/dispatcher`,
    );
    const aggregateSource = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_source/account`,
    );
    const source =
      sourceName === 'ServiceChain' ? serviceSource : aggregateSource;
    const service = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/reservations`,
    );
    const aggregate = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_destination/account`,
    );
    let loseServiceReply = true;
    let loseAggregateReply = true;
    const serviceAttempts: unknown[] = [];
    const aggregateAttempts: unknown[] = [];
    if (sourceName === 'ServiceChain') {
      const serviceAdmission = ServiceChain.prototype.admitFromServiceChain;
      vi.spyOn(
        ServiceChain.prototype,
        'admitFromServiceChain',
      ).mockImplementation(async function (this: ServiceChain, props) {
        const reply = await serviceAdmission.call(this, props);
        if (
          this.key.serviceName === 'reservations' &&
          reply.result._tag === 'Success'
        ) {
          serviceAttempts.push(props.command);
          if (loseServiceReply) {
            throw new Error('Lost Service admission reply after commit');
          }
        }
        return reply;
      });
      const aggregateAdmission = AggregateChain.prototype.admitFromServiceChain;
      vi.spyOn(
        AggregateChain.prototype,
        'admitFromServiceChain',
      ).mockImplementation(async function (this: AggregateChain, props) {
        const reply = await aggregateAdmission.call(this, props);
        if (
          this.key.aggregateId === 'acc_destination' &&
          reply.result._tag === 'Success'
        ) {
          aggregateAttempts.push(props.command);
          if (loseAggregateReply) {
            throw new Error('Lost Aggregate admission reply after commit');
          }
        }
        return reply;
      });
    } else {
      const serviceAdmission = ServiceChain.prototype.admitFromAggregateChain;
      vi.spyOn(
        ServiceChain.prototype,
        'admitFromAggregateChain',
      ).mockImplementation(async function (this: ServiceChain, props) {
        const reply = await serviceAdmission.call(this, props);
        if (
          this.key.serviceName === 'reservations' &&
          reply.result._tag === 'Success'
        ) {
          serviceAttempts.push(props.command);
          if (loseServiceReply) {
            throw new Error('Lost Service admission reply after commit');
          }
        }
        return reply;
      });
      const aggregateAdmission =
        AggregateChain.prototype.admitFromAggregateChain;
      vi.spyOn(
        AggregateChain.prototype,
        'admitFromAggregateChain',
      ).mockImplementation(async function (this: AggregateChain, props) {
        const reply = await aggregateAdmission.call(this, props);
        if (
          this.key.aggregateId === 'acc_destination' &&
          reply.result._tag === 'Success'
        ) {
          aggregateAttempts.push(props.command);
          if (loseAggregateReply) {
            throw new Error('Lost Aggregate admission reply after commit');
          }
        }
        return reply;
      });
    }
    const parent = {
      commandName: 'dispatchWork',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_delivery',
        expiresAt: 60_000,
        aggregateId: 'acc_destination',
      }),
      kind: 'system' as const,
    };
    const admission =
      sourceName === 'ServiceChain'
        ? await serviceSource.admitDirectSystemCommand({
            command: {
              ...parent,
              serviceName: 'dispatcher',
              serviceVersion: 1,
            },
          })
        : await aggregateSource.admitDirectSystemCommand({
            command: {
              ...parent,
              aggregateName: 'account',
              aggregateId: 'acc_source',
              aggregateVersion: 1,
            },
          });
    expect(admission.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect.poll(() => serviceAttempts.length).toBeGreaterThan(0);
    // The second destination is contacted even while the first acknowledgement is lost.
    await expect.poll(() => aggregateAttempts.length).toBeGreaterThan(0);
    const frozen = await runInDurableObject(source, (instance: ISourceChain) =>
      instance.db
        .select()
        .from(instance.schema.commandOperationOutbox)
        .orderBy(asc(instance.schema.commandOperationOutbox.operationIndex))
        .all(),
    );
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
      .poll(
        () =>
          runInDurableObject(
            service,
            ({ db, schema }) => db.select().from(schema.commands).all().length,
          ),
        { timeout: 3_000 },
      )
      .toBe(0);
    await evictDurableObject(service);
    await evictDurableObject(source);
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    loseServiceReply = false;
    await runInDurableObject(source, (instance: ISourceChain) =>
      instance.onAlarm(),
    );
    await expect
      .poll(() =>
        runInDurableObject(source, (instance: ISourceChain) =>
          instance.db
            .select()
            .from(instance.schema.commandOperationOutbox)
            .all(),
        ),
      )
      .toEqual([frozen[1]]);
    expect((await aggregate.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(aggregate);
    await expect
      .poll(
        () =>
          runInDurableObject(
            aggregate,
            ({ db, schema }) => db.select().from(schema.commands).all().length,
          ),
        { timeout: 3_000 },
      )
      .toBe(0);
    await evictDurableObject(aggregate);
    await evictDurableObject(source);
    loseAggregateReply = false;
    await runDurableObjectAlarm(source);
    await expect
      .poll(() =>
        runInDurableObject(source, (instance: ISourceChain) =>
          instance.db
            .select()
            .from(instance.schema.commandOperationOutbox)
            .all(),
        ),
      )
      .toEqual([]);
    expect(serviceAttempts).toEqual(serviceAttempts.map(() => first.command));
    expect(aggregateAttempts).toEqual(
      aggregateAttempts.map(() => second.command),
    );
    expect(
      await runInDurableObject(
        service,
        ({ db, schema }) =>
          db.select().from(schema.admissionPosition).get()?.lastIndex,
      ),
    ).toBe(1);
    expect(
      await runInDurableObject(
        aggregate,
        ({ db, schema }) =>
          db.select().from(schema.commandProgress).get()?.admittedThroughIndex,
      ),
    ).toBe(1);
    // Replies can arrive again after the source consumed both operations.
    const serviceDelivery = {
      position: { sourceIndex: 1, operationIndex: 0 },
      command: first.command,
    };
    const aggregateDelivery = {
      position: { sourceIndex: 1, operationIndex: 1 },
      command: second.command,
    };
    const sourceService = {
      systemId: getInstanceSystemId(),
      serviceName: 'dispatcher',
    };
    const sourceAggregate = {
      systemId: getInstanceSystemId(),
      aggregateId: 'acc_source',
      aggregateName: 'account',
    };
    const serviceRetry =
      sourceName === 'ServiceChain'
        ? await service.admitFromServiceChain({
            source: sourceService,
            ...serviceDelivery,
          })
        : await service.admitFromAggregateChain({
            source: sourceAggregate,
            ...serviceDelivery,
          });
    const aggregateRetry =
      sourceName === 'ServiceChain'
        ? await aggregate.admitFromServiceChain({
            source: sourceService,
            ...aggregateDelivery,
          })
        : await aggregate.admitFromAggregateChain({
            source: sourceAggregate,
            ...aggregateDelivery,
          });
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
    expect(serviceRetry.result).toEqual({
      _tag: 'Success',
      success: {
        acknowledgedSourceIndex: 1,
        acknowledgedOperationIndex: 0,
        destinationIndex: 1,
        id: serviceCommand.success.id,
      },
    });
    expect(aggregateRetry.result).toEqual({
      _tag: 'Success',
      success: {
        acknowledgedSourceIndex: 1,
        acknowledgedOperationIndex: 1,
        destinationIndex: 1,
        id: aggregateCommand.success.id,
      },
    });
    const attempts = [serviceAttempts.length, aggregateAttempts.length];
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(source);
    expect([serviceAttempts.length, aggregateAttempts.length]).toEqual(
      attempts,
    );
  },
  20_000,
);

it.each(['ServiceChain', 'AggregateChain'] as const)(
  '%s retains no child after source failure and keeps source success after destination refusal',
  async sourceName => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    const serviceSource = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/dispatcher`,
    );
    const aggregateSource = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_source/account`,
    );
    const source =
      sourceName === 'ServiceChain' ? serviceSource : aggregateSource;
    const destination = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/reservations`,
    );
    for (const [index, expiresAt] of [-1, -2].entries()) {
      const parent = {
        commandName: 'dispatchWork',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: `rsv_refusal_${index}`,
          expiresAt,
          aggregateId: 'acc_destination',
        }),
        kind: 'system',
      } as const;
      const admission =
        sourceName === 'ServiceChain'
          ? await serviceSource.admitDirectSystemCommand({
              command: {
                ...parent,
                serviceName: 'dispatcher',
                serviceVersion: 1,
              },
            })
          : await aggregateSource.admitDirectSystemCommand({
              command: {
                ...parent,
                aggregateName: 'account',
                aggregateId: 'acc_source',
                aggregateVersion: 1,
              },
            });
      expect(admission.result._tag).toBe('Success');
      expect((await source.executeCommandsThrough(index + 1)).result._tag).toBe(
        'Success',
      );
      const retained =
        sourceName === 'ServiceChain'
          ? await serviceSource.getServiceCommand({ serviceIndex: index + 1 })
          : await aggregateSource.getAggregateCommand({
              aggregateIndex: index + 1,
            });
      expect(retained.result).toMatchObject({
        _tag: 'Success',
        success: {
          outcome: { result: { _tag: index === 0 ? 'Failure' : 'Success' } },
        },
      });
      if (index === 0) {
        expect(
          await runInDurableObject(source, (instance: ISourceChain) =>
            instance.db
              .select()
              .from(instance.schema.commandOperationOutbox)
              .all(),
          ),
        ).toEqual([]);
        expect(
          await runInDurableObject(destination, ({ db, schema }) =>
            db.select().from(schema.commands).all(),
          ),
        ).toEqual([]);
      }
    }
    await expect
      .poll(() =>
        runInDurableObject(
          destination,
          ({ db, schema }) =>
            db.select().from(schema.admissionPosition).get()?.lastIndex,
        ),
      )
      .toBe(1);
    expect((await destination.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    expect(
      (await destination.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'reservation-create-refused' },
          },
        },
      },
    });
    await expect
      .poll(() =>
        runInDurableObject(source, (instance: ISourceChain) =>
          instance.db
            .select()
            .from(instance.schema.commandOperationOutbox)
            .all(),
        ),
      )
      .toEqual([]);
    const retained =
      sourceName === 'ServiceChain'
        ? await serviceSource.getServiceCommand({ serviceIndex: 2 })
        : await aggregateSource.getAggregateCommand({ aggregateIndex: 2 });
    expect(retained.result).toMatchObject({
      _tag: 'Success',
      success: { outcome: { result: { _tag: 'Success' } } },
    });
    const child =
      sourceName === 'ServiceChain'
        ? await serviceSource.getServiceCommand({ serviceIndex: 3 })
        : await aggregateSource.getAggregateCommand({ aggregateIndex: 3 });
    expect(child.result).toEqual({ _tag: 'Success', success: null });
  },
  20_000,
);

it('separates Node and recorded Aggregate admissions and rejects malformed RPC input before retention', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_admission/account`,
  );
  const systemCommand = {
    commandName: 'receiveCommand',
    contractVersion: 1,
    payload: '{}',
    aggregateId: 'acc_admission',
    aggregateName: 'account',
    aggregateVersion: 1,
    kind: 'system' as const,
  };
  const actorCommand: typeof EncodedActorAggregateCommandSchema.Type = {
    ...systemCommand,
    id: 'cmd_untrusted',
    kind: 'actor',
    actorName: 'reader',
    actorVersion: 1,
    claims: { userId: 'one' },
    nodeId: 'node_admission',
    sessionName: 'reader',
    pushIndex: 1,
  };
  const agentCommand: typeof AgentAggregateSubmissionSchema.Type = {
    commandName: systemCommand.commandName,
    contractVersion: systemCommand.contractVersion,
    payload: systemCommand.payload,
    aggregateId: systemCommand.aggregateId,
    aggregateName: systemCommand.aggregateName,
    aggregateVersion: systemCommand.aggregateVersion,
    kind: 'agent',
    agentName: 'background',
    agentVersion: 1,
  };
  expect((await source.awaitStartup()).result._tag).toBe('Success');
  const before = await runInDurableObject(
    source,
    async ({ db, schema }, { storage }) => {
      await storage.deleteAlarm();
      return db
        .select()
        .from(schema.commands)
        .orderBy(schema.commands.aggregateIndex)
        .all();
    },
  );
  const { pushIndex: _pushIndex, ...missingPosition } = actorCommand;
  const observation = {
    _tag: 'Success',
    success: null,
    recordedAt: new Date(1_000).toISOString(),
  };
  for (const command of [
    { ...missingPosition, id: 'cmd_missing_position' },
    { ...actorCommand, id: 'cmd_null_node', nodeId: null },
    { ...actorCommand, id: 'cmd_null_session', sessionName: null },
    { ...systemCommand, id: 'cmd_null_producer', nodeId: null },
    { ...actorCommand, id: 'cmd_mixed_fields', agentName: 'background' },
    {
      ...systemCommand,
      id: 'cmd_forged_external',
      kind: 'external',
      originCommandId: actorCommand.id,
      externalOutcome: observation,
    },
    {
      ...systemCommand,
      id: 'cmd_ordinary_observation',
      externalOutcome: observation,
    },
    { ...systemCommand, id: 'cmd_wrong_instance', aggregateId: 'acc_other' },
    { ...systemCommand, id: 'cmd_wrong_aggregate', aggregateName: 'other' },
  ]) {
    // Exercise the public RPC decoder with unknown wire input, without casting it into internal admitted props.
    const rejected = await Reflect.apply(
      source.admitFromAggregateNode,
      source,
      [{ commands: [command] }],
    );
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-chain-command-invalid' },
    });
  }
  expect(
    await runInDurableObject(source, ({ db, schema }) =>
      db
        .select()
        .from(schema.commands)
        .orderBy(schema.commands.aggregateIndex)
        .all(),
    ),
  ).toEqual(before);
  expect(
    (await source.admitFromAggregateNode({ commands: [actorCommand] })).result
      ._tag,
  ).toBe('Failure');
  expect(
    (
      await source.activateAgentVersion({
        agentName: 'background',
        agentVersion: 1,
      })
    ).result._tag,
  ).toBe('Success');
  expect(
    (
      await source.admitFromAggregateAgentNode({
        source: {
          systemId: getInstanceSystemId(),
          aggregateName: 'account',
          aggregateId: 'acc_admission',
          agentName: 'background',
        },
        pushIndex: 1,
        command: agentCommand,
      })
    ).result._tag,
  ).toBe('Failure');
  expect(
    (
      await source.admitFromServiceChain({
        source: {
          systemId: getInstanceSystemId(),
          serviceName: 'dispatcher',
        },
        position: { sourceIndex: 8, operationIndex: 3 },
        command: systemCommand,
      })
    ).result,
  ).toEqual({
    _tag: 'Success',
    success: {
      acknowledgedSourceIndex: 8,
      acknowledgedOperationIndex: 3,
      destinationIndex: 1,
      id: expect.stringMatching(/^cmd_account_/u),
    },
  });
});

it('retains Aggregate producer checkpoints independently and rolls back ordered admission', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_retry/account`,
  );
  expect((await source.awaitStartup()).result._tag).toBe('Success');
  await runInDurableObject(source, async ({ db, schema, key }, { storage }) => {
    expect(db.select().from(schema.commandProgress).all()).toMatchObject([
      { singleton: 1, admittedThroughIndex: 0, finalizedThroughIndex: 0 },
    ]);
    const command: typeof AggregateNodePushSchema.Type = {
      commandName: 'receiveCommand',
      contractVersion: 1,
      payload: '{}',
      aggregateId: key.aggregateId,
      aggregateName: key.aggregateName,
      aggregateVersion: 1,
      kind: 'actor',
      actorName: 'viewer',
      actorVersion: 1,
      claims: { aggregateId: key.aggregateId, userId: 'one' },
      nodeId: 'node_retry',
      sessionName: 'reader',
      pushIndex: 1,
    };
    const submit = (commands: readonly (typeof command)[]) =>
      config.managedRuntime.runPromise(
        admitFromAggregateNodeTx(db, {
          entries: commands.map(command => ({ command, registered })),
          key,
        }),
      );
    const [firstAck] = await submit([command]);
    expect(firstAck).toEqual({
      _tag: 'Admitted',
      id: expect.stringMatching(/^cmd_account_/),
    });
    const before = db.select().from(schema.commands).all();
    const progress = db.select().from(schema.commandProgress).all();
    expect(progress).toMatchObject([
      { singleton: 1, admittedThroughIndex: 1, finalizedThroughIndex: 0 },
    ]);
    const producers = db.select().from(schema.nodeProducers).all();
    const next = {
      ...command,

      pushIndex: 2,
    };
    for (const [changed, code] of [
      [{ ...command, payload: '{"value":2}' }, 'node-admission-conflict'],
      [{ ...command, actorVersion: 2 }, 'node-admission-identity-mismatch'],
      [
        { ...next, claims: { ...command.claims, extra: true } },
        'node-admission-identity-mismatch',
      ],
      [{ ...next, pushIndex: 3 }, 'node-admission-index-mismatch'],
    ] as const) {
      const failed = await config.managedRuntime.runPromise(
        admitFromAggregateNodeTx(db, {
          entries: [{ command: changed, registered }],
          key,
        }).pipe(Effect.flip),
      );
      expect(failed).toMatchObject({ code });
    }
    for (const later of [
      { ...command, payload: 'changed older input' },
      {
        ...command,

        pushIndex: 3,
        commandName: 'unregistered',
      },
      { ...command, pushIndex: 4 },
    ]) {
      await expect(submit([next, later])).rejects.toBeDefined();
      expect(db.select().from(schema.commands).all()).toEqual(before);
      expect(db.select().from(schema.commandProgress).all()).toEqual(progress);
      expect(db.select().from(schema.nodeProducers).all()).toEqual(producers);
    }
    const other = { ...command, nodeId: 'node_other' };
    const [secondAck, otherAck] = await submit([next, other]);
    expect(otherAck).toEqual({
      _tag: 'Admitted',
      id: expect.stringMatching(/^cmd_account_/),
    });
    expect(otherAck).not.toEqual(firstAck);
    expect(otherAck).not.toEqual(secondAck);
    expect(await submit([command, next, other])).toEqual([
      { _tag: 'AlreadyAdmitted' },
      secondAck,
      otherAck,
    ]);
    db.transaction(tx => {
      tx.update(schema.commandProgress).set({ finalizedThroughIndex: 3 }).run();
      tx.insert(schema.replaySubscribers)
        .values({
          aggregateVersion: 1,
          initializationThroughIndex: 0,
          pendingBranchFloor: null,
          branchFrom: null,
          rebuildFrom: null,
          acknowledgedAggregateIndex: 3,
        })
        .onConflictDoUpdate({
          target: schema.replaySubscribers.aggregateVersion,
          set: { acknowledgedAggregateIndex: 3 },
        })
        .run();
      // Every enrolled branch has acknowledged these three published commands.
      tx.update(schema.replaySubscribers)
        .set({ pendingBranchFloor: null, acknowledgedAggregateIndex: 3 })
        .run();
      compactAggregateHistory(tx, [1]);
    });
    const savedProgress = db.select().from(schema.commandProgress).all();
    expect(savedProgress).toMatchObject([{ compactedThroughIndex: 3 }]);
    const savedProducers = db.select().from(schema.nodeProducers).all();
    expect(savedProducers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: command.nodeId, lastPushIndex: 2 }),
        expect.objectContaining({ nodeId: other.nodeId, lastPushIndex: 1 }),
      ]),
    );
    expect(db.select().from(schema.commands).all()).toEqual([]);
    await storage.deleteAlarm();
  });
});

it('rejects stale Aggregate positions and leaves the checkpoint unchanged at capacity', async () => {
  expect(
    (
      await env.SYSTEM_REPO.getByName('system').registerSystemSpec({
        spec: makeSystemSpec({ system }),
      })
    ).result._tag,
  ).toBe('Success');
  const source = env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_capacity/account`,
  );
  await runInDurableObject(source, async (chain, { storage }) => {
    const { db, schema, key, repoAlarms } = chain;
    const command = {
      aggregateName: key.aggregateName,
      aggregateId: key.aggregateId,
      aggregateVersion: 1,
      commandName: 'receiveCommand',
      contractVersion: 1,
      payload: '{}',
      kind: 'system' as const,
    };
    const producer = { systemId: key.systemId, serviceName: 'dispatcher' };
    const delivery = {
      key,
      command,
      source: serviceCommandProducer.address(producer),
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
    const before = db.select().from(schema.recordedCommandCheckpoints).all();
    expect(before).toEqual([
      {
        source: serviceCommandProducer.address(producer),
        sourceIndex: 128,
        operationIndex: 3,
        destinationIndex: 64,
      },
    ]);
    await expect(
      config.managedRuntime.runPromise(
        admitRecordedAggregateCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 126, operationIndex: 3 },
          },
          undefined,
        ),
      ),
    ).rejects.toMatchObject({ code: 'recorded-command-position-stale' });
    expect(
      await config.managedRuntime.runPromise(
        admitRecordedAggregateCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 128, operationIndex: 3 },
          },
          undefined,
        ),
      ),
    ).toEqual({
      acknowledgedSourceIndex: 128,
      acknowledgedOperationIndex: 3,
      destinationIndex: 64,
      id: expect.stringMatching(/^cmd_account_/u),
    });
    await expect(
      config.managedRuntime.runPromise(
        admitRecordedAggregateCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 128, operationIndex: 3 },
            command: {
              ...command,
              payload: '{"changed":true}',
            },
          },
          undefined,
        ),
      ),
    ).rejects.toMatchObject({ code: 'aggregate-recorded-command-conflict' });
    await expect(
      config.managedRuntime.runPromise(
        admitRecordedAggregateCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 128, operationIndex: 4 },
          },
          registered,
        ),
      ),
    ).rejects.toMatchObject({ code: 'aggregate-admission-backlog-full' });
    expect(db.select().from(schema.recordedCommandCheckpoints).all()).toEqual(
      before,
    );
    expect(
      db.select().from(schema.commandProgress).get()?.admittedThroughIndex,
    ).toBe(64);
    await storage.deleteAlarm();
  });
});
