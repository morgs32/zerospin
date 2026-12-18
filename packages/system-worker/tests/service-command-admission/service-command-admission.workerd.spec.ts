import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import {
  DirectSystemServiceCommandSchema,
  EncodedAggregateCommandSchema,
  EncodedServiceCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { upgradeAggregateContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateContractRelease';
import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import { prepareCommandOperation } from '@zerospin/core/contracts/prepareCommandOperation';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { primitives } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the Shopping release's actual cross-owner command declaration.
import { userAggregateReleaseV1 } from '../../../../examples/shopping/src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the Shopping release's actual cross-owner command declaration.
import { marketplaceServiceReleaseV1 } from '../../../../examples/shopping/src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the Shopping release's actual cross-owner command declaration.
import { promotionServiceReleaseV1 } from '../../../../examples/shopping/src/zerospin/services/promotion/promotionServiceReleaseV1.ts';
import {
  aggregateCommandProducer,
  serviceCommandProducer,
} from '../../src/commandOperations/recordedCommandProducer.ts';
import {
  validateNativeAggregateAdmission,
  validateNativeServiceAdmission,
} from '../../src/ownerOperations/validateReleaseAdmission.ts';
import { admitFromServiceNode } from '../../src/ServiceChain/admitFromServiceNode/admitFromServiceNode.ts';
import { admitRecordedServiceCommand } from '../../src/ServiceChain/admitRecordedServiceCommand.ts';
import { compactServiceHistory } from '../../src/ServiceChain/compactServiceHistory.ts';

import config, { system } from './system.ts';

// Inspect the committed admission before background execution can consume the fixture.
beforeEach(() => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('registers a Service Node before its first admitted command', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const chain = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const binding = {
    nodeId: 'node_early_registration',
    serviceVersion: 1,
    sessionName: 'operator',
    actorName: 'operator',
    actorVersion: 1,
    claims: { userId: 'one', department: 'billing' },
  };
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
        claims: { userId: 'two' },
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
  await runInDurableObject(chain, async ({ db, key, repoAlarms }) => {
    const previous = env.ZEROSPIN_LOCAL_DEVELOPMENT;
    env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
    try {
      const command = {
        commandName: 'performReservationWork',
        contractVersion: 1,
        serviceName: 'reservations',
        serviceVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_parent',
          expiresAt: 60_000,
          mode: 'noop',
        }),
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
        admitFromServiceNode({
          commitWithRecovery: repoAlarms.commitWithRecovery,
          admission: () => Effect.void,
          db,
          key,
          commands: [stale],
        }).pipe(Effect.result),
      );
      expect(missing).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'node-producer-not-registered' },
      });
      const admitted = await config.managedRuntime.runPromise(
        admitFromServiceNode({
          commitWithRecovery: repoAlarms.commitWithRecovery,
          admission: () => Effect.void,
          db,
          key,
          commands: [command],
        }),
      );
      expect(admitted).toEqual([
        { _tag: 'Admitted', id: expect.stringMatching(/^cmd_reservations_/) },
      ]);
    } finally {
      if (previous === undefined) delete env.ZEROSPIN_LOCAL_DEVELOPMENT;
      else env.ZEROSPIN_LOCAL_DEVELOPMENT = previous;
    }
  });
});

it('round-trips flat command variants and refuses contradictory envelopes', () => {
  const common = {
    id: 'cmd_shape',
    commandName: 'example',
    contractVersion: 1,
    payload: '{}',
  };
  const actor = {
    ...common,
    kind: 'actor',
    actorName: 'operator',
    actorVersion: 1,
    claims: { userId: 'one' },
    nodeId: 'node_shape',
    sessionName: 'operator',
    pushIndex: 1,
  };
  const directActor = {
    ...common,
    kind: 'actor',
    actorName: 'operator',
    actorVersion: 1,
    claims: { userId: 'one' },
  };
  const observation = {
    _tag: 'Success',
    success: null,
    recordedAt: new Date(1_000),
  };
  const externalCommand = {
    ...common,
    kind: 'external',
    originCommandId: 'cmd_parent',
    externalOutcome: observation,
  };
  for (const schema of [
    EncodedAggregateCommandSchema,
    EncodedServiceCommandSchema,
  ]) {
    const owner =
      schema === EncodedAggregateCommandSchema
        ? {
            aggregateId: 'acc_shape',
            aggregateName: 'account',
            aggregateVersion: 1,
          }
        : { serviceName: 'reservations', serviceVersion: 1 };
    const decode = Schema.decodeUnknownSync(Schema.toType(schema), {
      onExcessProperty: 'error',
    });
    const encode = Schema.encodeSync(schema);
    for (const variant of [
      actor,
      {
        ...common,
        kind: 'agent',
        agentName: 'expiry',
        agentVersion: 1,
        pushIndex: 1,
      },
      { ...common, kind: 'system' },
    ]) {
      const command = decode({ ...variant, ...owner });
      expect(Schema.decodeUnknownSync(schema)(encode(command))).toEqual(
        command,
      );
    }
    for (const variant of [
      directActor,
      { ...directActor, nodeId: null, sessionName: null, pushIndex: null },
      { ...directActor, nodeId: 'node_partial' },
      { ...actor, nodeId: '' },
      { ...actor, sessionName: '' },
      { ...actor, pushIndex: 0 },
      { ...actor, pushIndex: Number.MAX_SAFE_INTEGER + 1 },
      { ...actor, externalOutcome: observation },
      { ...actor, origin: { kind: 'actor' } },
      { ...actor, agentName: 'expiry' },
      externalCommand,
    ]) {
      expect(() => decode({ ...variant, ...owner })).toThrow();
    }
  }
});

it('binds each Node push once while independent producers survive history pruning', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );

  await runInDurableObject(source, async chain => {
    const { db, schema, key, repoAlarms } = chain;
    const inputs = [
      { nodeId: 'node_one', pushIndex: 1 },
      { nodeId: 'node_one', pushIndex: 2 },
      { nodeId: 'node_two', pushIndex: 1 },
    ].map(({ nodeId, pushIndex }) => ({
      commandName: 'performReservationWork',
      contractVersion: 1,
      serviceName: 'reservations',
      serviceVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_parent',
        expiresAt: 60_000,
        mode: 'noop',
      }),
      kind: 'actor',
      actorName: 'operator',
      actorVersion: 1,
      claims: { userId: 'one', department: 'billing' },
      nodeId,
      sessionName: 'operator',
      pushIndex,
    }));
    const admitted = await config.managedRuntime.runPromise(
      admitFromServiceNode({
        commitWithRecovery: repoAlarms.commitWithRecovery,
        admission: () => Effect.void,
        db,
        key,
        commands: inputs,
      }),
    );
    expect(admitted).toEqual(
      inputs.map(() => ({
        _tag: 'Admitted',
        id: expect.stringMatching(/^cmd_reservations_/),
      })),
    );
    expect(
      new Set(admitted.map(reply => reply._tag === 'Admitted' && reply.id))
        .size,
    ).toBe(3);
    const before = db
      .select()
      .from(schema.commands)
      .orderBy(schema.commands.serviceIndex)
      .all();
    expect(before[0]).toMatchObject({
      kind: 'actor',
      actorName: 'operator',
      nodeId: 'node_one',
      pushIndex: 1,
    });
    const actorInput = inputs[0];
    const systemInput = {
      id: 'cmd_system',
      commandName: 'performReservationWork',
      contractVersion: 1,
      serviceName: 'reservations',
      serviceVersion: 1,
      payload: '{}',
      kind: 'system',
    };
    if (actorInput === undefined || systemInput === undefined) {
      expect.fail('Expected Actor and System inputs');
    }
    for (const command of [
      { ...actorInput, id: 'cmd_missing_node', nodeId: null },
      { ...actorInput, id: 'cmd_missing_session', sessionName: null },
      { ...actorInput, id: 'cmd_missing_position', pushIndex: null },
      { ...systemInput, id: 'cmd_mixed_kind', actorName: 'operator' },
      {
        ...systemInput,
        id: 'cmd_forged_external',
        kind: 'external',
        originCommandId: 'cmd_producer_0',
        externalOutcome: {
          _tag: 'Success',
          success: null,
          recordedAt: new Date(),
        },
      },
    ]) {
      const rejected = await config.managedRuntime.runPromise(
        admitFromServiceNode({
          commitWithRecovery: repoAlarms.commitWithRecovery,
          admission: () => Effect.void,
          db,
          key,
          commands: [command],
        }).pipe(Effect.flip),
      );
      expect(rejected).toMatchObject({
        code: 'service-admission-encode-failed',
      });
    }
    expect(
      db
        .select()
        .from(schema.commands)
        .orderBy(schema.commands.serviceIndex)
        .all(),
    ).toEqual(before);
    const conflict = await config.managedRuntime.runPromise(
      admitFromServiceNode({
        commitWithRecovery: repoAlarms.commitWithRecovery,
        admission: () => Effect.void,
        db,
        key,
        commands: [{ ...inputs[0], id: 'cmd_conflict' }],
      }).pipe(Effect.flip),
    );
    expect(conflict).toMatchObject({
      code: 'service-admission-encode-failed',
    });
    for (const changed of [
      { pushIndex: 1, actorVersion: 2 },
      {
        pushIndex: 3,
        claims: { changed: true },
      },
      { pushIndex: 4 },
    ]) {
      const failure = await config.managedRuntime.runPromise(
        admitFromServiceNode({
          commitWithRecovery: repoAlarms.commitWithRecovery,
          admission: () => Effect.void,
          db,
          key,
          commands: [{ ...actorInput, ...changed }],
        }).pipe(Effect.flip),
      );
      expect(failure).toMatchObject({
        code:
          changed.pushIndex === 4
            ? 'node-admission-index-mismatch'
            : 'node-admission-identity-mismatch',
      });
      expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(
        3,
      );
    }
    const first = before[0];
    if (first === undefined) expect.fail('Expected a retained Node command');
    expect(() =>
      db
        .insert(schema.commands)
        .values({ ...first, id: 'cmd_duplicate', serviceIndex: 6 })
        .run(),
    ).toThrow();
    expect(
      db
        .select()
        .from(schema.commands)
        .orderBy(schema.commands.serviceIndex)
        .all(),
    ).toEqual(before);
    const positions = db.select().from(schema.nodeProducers).all();
    const next = {
      ...actorInput,

      pushIndex: 3,
    };
    const failed = await config.managedRuntime.runPromise(
      admitFromServiceNode({
        commitWithRecovery: repoAlarms.commitWithRecovery,
        admission: () => Effect.void,
        db,
        key,
        commands: [next, { ...next, pushIndex: 5 }],
      }).pipe(Effect.flip),
    );
    expect(failed).toMatchObject({
      code: 'node-admission-index-mismatch',
      extra: { expectedPushIndex: 4 },
    });
    expect(db.select().from(schema.nodeProducers).all()).toEqual(positions);
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(3);
    expect(db.select().from(schema.commands).all()).toEqual(before);
    db.transaction(tx => {
      tx.insert(schema.finalizedPosition)
        .values({ singleton: 1, lastIndex: 3, compactedThroughIndex: 0 })
        .onConflictDoUpdate({
          target: schema.finalizedPosition.singleton,
          set: { lastIndex: 3 },
        })
        .run();
      tx.insert(schema.replaySubscribers)
        .values({
          serviceVersion: 1,
          initializationThroughIndex: 0,
          pendingBranchFloor: null,
          listed: true,
          acknowledgedServiceIndex: 3,
        })
        .onConflictDoUpdate({
          target: schema.replaySubscribers.serviceVersion,
          set: { listed: true, acknowledgedServiceIndex: 3 },
        })
        .run();
      compactServiceHistory(tx);
    });
    expect(
      db.select().from(schema.finalizedPosition).get()?.compactedThroughIndex,
    ).toBe(3);
    const savedProgress = db.select().from(schema.admissionPosition).all();
    const acknowledgements = await config.managedRuntime.runPromise(
      admitFromServiceNode({
        commitWithRecovery: repoAlarms.commitWithRecovery,
        admission: () => Effect.void,
        db,
        key,
        commands: [
          { ...actorInput, payload: 'invalid fresh payload' },
          inputs[1],
          inputs[2],
        ],
      }),
    );
    expect(acknowledgements).toEqual([
      { _tag: 'AlreadyAdmitted' },
      admitted[1],
      admitted[2],
    ]);
    expect(db.select().from(schema.commands).all()).toEqual([]);
    expect(db.select().from(schema.nodeProducers).all()).toEqual(positions);
    expect(db.select().from(schema.admissionPosition).all()).toEqual(
      savedProgress,
    );
  });
});

it("admits Shopping's frozen commitPromotion once when AggregateChain repeats delivery", async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const shoppingSpec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      aggregates: { user: { releases: { 1: userAggregateReleaseV1 } } },
      services: {
        marketplace: { releases: { 1: marketplaceServiceReleaseV1 } },
        promotion: { releases: { 1: promotionServiceReleaseV1 } },
      },
    }),
  });
  const { applyPurchaseQuote } = userAggregateReleaseV1.contracts;
  const recorded = await Effect.runPromise(
    Effect.gen(function* () {
      const operation =
        yield* applyPurchaseQuote.operations.commitPromotion.make({
          payload: {
            id: 'prv_checkout',
            aggregateId: 'agg_shop',
            cartId: 'crt_checkout',
            purchaseId: 'pur_checkout',
          },
        });
      return yield* prepareCommandOperation({
        declaration: { commandName: 'applyPurchaseQuote' },
        sourceRelease: userAggregateReleaseV1,
        operation,
      });
    }),
  );
  if (recorded.type !== 'service') {
    throw new Error('Expected a Service command');
  }
  const command = recorded.command;
  expect(command).toMatchObject({
    serviceName: 'promotion',
    serviceVersion: 1,
    commandName: 'commitPromotion',
  });
  const chain = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/promotion`,
  );
  await runInDurableObject(chain, async ({ db, key, schema, repoAlarms }) => {
    const delivery = {
      key,
      command,
      commitWithRecovery: repoAlarms.commitWithRecovery,
      source: aggregateCommandProducer.address({
        systemId: key.systemId,
        aggregateName: 'user',
        aggregateId: 'agg_shop',
      }),
      position: { sourceIndex: 8, operationIndex: 1 },
    };
    // Repeat the same delivery after losing the first admission reply.
    const first = await config.managedRuntime.runPromise(
      admitRecordedServiceCommand(db, delivery, shoppingSpec),
    );
    expect(
      await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(db, delivery, shoppingSpec),
      ),
    ).toEqual(first);
    expect(db.select().from(schema.commands).all()).toMatchObject([
      { id: first.id, commandName: 'commitPromotion', serviceIndex: 1 },
    ]);
  });
});

it('keeps one sparse recorded checkpoint and recovers only its assignment at capacity', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  const spec = makeSystemSpec({ system });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, async chain => {
    const { db, schema, key, repoAlarms } = chain;
    const producer = { systemId: key.systemId, serviceName: 'origin' };
    const command = Schema.decodeUnknownSync(DirectSystemServiceCommandSchema)({
      commandName: 'performReservationWork',
      contractVersion: 1,
      serviceName: key.serviceName,
      serviceVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_parent',
        expiresAt: 60_000,
        mode: 'noop',
      }),
      kind: 'system',
    });
    const delivery = {
      key,
      command,
      source: serviceCommandProducer.address(producer),
      commitWithRecovery: repoAlarms.commitWithRecovery,
    };
    for (let index = 1; index <= 64; index += 1) {
      await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: index * 3, operationIndex: 2 },
          },
          spec,
        ),
      );
    }
    const admitted = db.select().from(schema.admissionPosition).get();
    const retained = db.select().from(schema.recordedCommandCheckpoints).all();
    expect(retained).toEqual([
      {
        source: serviceCommandProducer.address(producer),
        sourceIndex: 192,
        operationIndex: 2,
        destinationIndex: 64,
      },
    ]);
    for (const position of [
      { sourceIndex: 189, operationIndex: 2 },
      { sourceIndex: 192, operationIndex: 1 },
    ]) {
      await expect(
        config.managedRuntime.runPromise(
          admitRecordedServiceCommand(
            db,
            {
              ...delivery,
              position,
            },
            undefined,
          ),
        ),
      ).rejects.toMatchObject({ code: 'recorded-command-position-stale' });
    }
    expect(
      await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 195, operationIndex: 0 },
          },
          spec,
        ).pipe(Effect.flip),
      ),
    ).toMatchObject({ code: 'service-admission-backlog-full' });
    expect(db.select().from(schema.admissionPosition).get()).toEqual(admitted);
    expect(db.select().from(schema.recordedCommandCheckpoints).all()).toEqual(
      retained,
    );
    const last = db.select().from(schema.commands).all().at(-1);
    if (!last) expect.fail('Missing admitted command');
    expect(
      await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 192, operationIndex: 2 },
          },
          undefined,
        ),
      ),
    ).toEqual({
      acknowledgedSourceIndex: 192,
      acknowledgedOperationIndex: 2,
      destinationIndex: 64,
      id: last.id,
    });
    expect(
      await config.managedRuntime.runPromise(
        admitRecordedServiceCommand(
          db,
          {
            ...delivery,
            position: { sourceIndex: 192, operationIndex: 2 },
            command: {
              ...command,
              payload: '{changed}',
            },
          },
          undefined,
        ).pipe(Effect.flip),
      ),
    ).toMatchObject({ code: 'service-recorded-command-conflict' });
    expect(db.select().from(schema.admissionPosition).get()).toEqual(admitted);
  });
});

it('requires exact fresh versions while replay adapts omitted historical versions for both owners', async () => {
  const aggregateV1 = makeAggregateContractRelease(
    defineAggregateContract('recordValue'),
    {
      version: 1,
      payload: { value: primitives.integer() },
    },
  );
  const aggregateV2 = upgradeAggregateContractRelease(aggregateV1, {
    version: 2,
    payload: { value: primitives.text() },
    up: props => {
      const { payload } = props;
      return Effect.succeed({ value: String(payload.value) });
    },
  });
  const aggregateV3 = upgradeAggregateContractRelease(aggregateV2, {
    version: 3,
  });
  const serviceV1 = makeServiceContractRelease(
    defineServiceContract('recordValue'),
    {
      version: 1,
      payload: { value: primitives.integer() },
    },
  );
  const serviceV2 = upgradeServiceContractRelease(serviceV1, {
    version: 2,
    payload: { value: primitives.text() },
    up: props => {
      const { payload } = props;
      return Effect.succeed({ value: String(payload.value) });
    },
  });
  const serviceV3 = upgradeServiceContractRelease(serviceV2, {
    version: 3,
    down: props => {
      const { payload } = props;
      return Effect.succeed(payload);
    },
  });
  const replaySystem = makeSystem({
    name: 'historical-admission',
    aggregates: {
      'historical-aggregate': {
        releases: {
          2: makeAggregateRelease(
            { name: 'historical-aggregate' },
            {
              version: 2,
              models: {},
              actors: {},
              system: { recordValue: aggregateV3 },
              external: {},
            },
          ),
        },
      },
    },
    services: {
      'historical-service': {
        releases: {
          2: makeServiceRelease(
            { name: 'historical-service' },
            {
              version: 2,
              models: {},
              actors: {},
              system: { recordValue: serviceV2 },
              external: {},
            },
          ),
        },
      },
    },
  });
  const spec = makeSystemSpec({ system: replaySystem });
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const aggregateCommand = Schema.decodeUnknownSync(
    EncodedAggregateCommandSchema,
  )({
    id: 'cmd_historical_aggregate',
    commandName: 'recordValue',
    contractVersion: 1,
    kind: 'system',
    payload: JSON.stringify({ value: 7 }),
    aggregateId: 'hag_history',
    aggregateName: 'historical-aggregate',
    aggregateVersion: 2,
  });
  const serviceCommand = Schema.decodeUnknownSync(EncodedServiceCommandSchema)({
    id: 'cmd_historical_service',
    commandName: 'recordValue',
    contractVersion: 1,
    kind: 'system',
    payload: JSON.stringify({ value: 7 }),
    serviceName: 'historical-service',
    serviceVersion: 2,
  });
  expect(
    await Effect.runPromise(
      validateNativeAggregateAdmission(aggregateCommand, replaySystem).pipe(
        Effect.flip,
      ),
    ),
  ).toMatchObject({ code: 'aggregate-chain-command-invalid' });
  expect(
    await Effect.runPromise(
      validateNativeServiceAdmission(serviceCommand, replaySystem).pipe(
        Effect.flip,
      ),
    ),
  ).toMatchObject({ code: 'admission-contract-not-found' });
  await Effect.runPromise(
    validateNativeAggregateAdmission(
      {
        ...aggregateCommand,
        contractVersion: 3,
        payload: JSON.stringify({ value: 'fresh' }),
      },
      replaySystem,
    ),
  );
  await Effect.runPromise(
    validateNativeServiceAdmission(
      {
        ...serviceCommand,
        contractVersion: 2,
        payload: JSON.stringify({ value: 'fresh' }),
      },
      replaySystem,
    ),
  );
  expect(
    await Effect.runPromise(
      decodeAndAdaptPayload(aggregateV3, { command: aggregateCommand }),
    ),
  ).toEqual({ value: '7' });
  expect(
    await Effect.runPromise(
      decodeAndAdaptPayload(serviceV2, { command: serviceCommand }),
    ),
  ).toEqual({ value: '7' });
  const newerServiceCommand = {
    ...serviceCommand,
    contractVersion: serviceV3.version,
    payload: JSON.stringify({ value: 'future' }),
  };
  expect(
    await Effect.runPromise(
      validateNativeServiceAdmission(newerServiceCommand, replaySystem).pipe(
        Effect.flip,
      ),
    ),
  ).toMatchObject({ code: 'admission-contract-not-found' });
  expect(
    await Effect.runPromise(
      decodeAndAdaptPayload(serviceV2, { command: newerServiceCommand }),
    ),
  ).toEqual({ value: 'future' });
  expect(
    Object.keys(
      spec.services['historical-service']?.contractVersions.recordValue ?? {},
    ),
  ).toEqual(['1', '2', '3']);
});
