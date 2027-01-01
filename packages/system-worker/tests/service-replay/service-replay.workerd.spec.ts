import {
  prepareFactFields,
  receivingActorFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { materializeCommandTx } from '@zerospin/owner-release-worker/ServiceVersionRepo/materializeCommandTx';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { primitives } from '@zerospin/shapes';
import * as shapeIds from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { getTableName, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, assert, beforeEach, expect, vi } from 'vitest';

import type { IOwnerReleaseWorkerBinding } from '../../src/ownerOperations/ownerReleaseWorkerBindings.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { getServiceChain } from '../../src/ServiceChain/getServiceChain.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import {
  prepareServiceReplaySource,
  type IPreparedServiceReplayInput,
} from '../../src/serviceReplayAdapter/prepareServiceReplaySource.ts';
import { decodeServiceEvaluatedCommandRow } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import type { IServiceVersionRepo } from '../../src/ServiceVersionRepo/types.ts';
import { forwardSessionSocket } from '../../src/SystemRepo/handleFetch/forwardSessionSocket.ts';
import {
  reservationWorkEvaluations,
  resetReservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { observeServiceRecovery } from '../observeServiceRecovery.ts';
import { testIn } from '../workerdProject.ts';

import { resetBookingClerkPolicy } from './bookingClerkV1.ts';
import { authenticate, authorize } from './employeeV2.ts';
import { employeeV3 } from './employeeV3.ts';
import { extendedReservationsV1 } from './extendedReservationsV1.ts';
import { extendedReservationsV2 } from './extendedReservationsV2.ts';
import { historicalReservationsV1 } from './historicalReservationsV1.ts';
import { historicalReservationsV2 } from './historicalReservationsV2.ts';
import { operatorV1 } from './operatorV1.ts';
import { preferencesV1 } from './preferencesV1.ts';
import { extensionInputs, replayEvaluationsPath } from './reservationsV2.ts';
import config, { system } from './system.ts';

const runtime = config.managedRuntime;
const invalidSource = 'service-replay-adapter-source-invalid';
const it = testIn('service-replay');
const historical = testIn('service-replay-historical');

declare global {
  namespace Cloudflare {
    interface Env {
      REPLAY_PARALLEL_RELEASE: Fetcher &
        Pick<
          IOwnerReleaseWorkerBinding,
          | 'getServiceEvaluatedCommand'
          | 'catchupServiceCommands'
          | 'getServiceVersionRepoTableRows'
        >;
    }
  }
}

async function rows(
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
  tableName: string,
) {
  const { result } = await repo.getRepoTableRows({ tableName });
  if (result._tag === 'Failure') throw new Error(result.failure.message);
  return result.success.rows;
}

async function readMaterialization(
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
) {
  return {
    resources: await rows(repo, getTableName(reservation.drizzleSchema)),
    head: await rows(repo, 'materializationHead'),
  };
}

async function readParallelEvaluations() {
  const response = await env.REPLAY_PARALLEL_RELEASE.fetch(
    new URL(replayEvaluationsPath, 'https://release.internal'),
  );
  if (!response.ok) throw new Error('Replay observations unavailable');
  return Schema.decodeUnknownSync(
    Schema.Struct({
      evaluations: Schema.Number,
      extensionInputs: Schema.Array(Schema.Unknown),
    }),
  )(await response.json());
}

beforeEach(async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
  resetBookingClerkPolicy();
  resetReservationWorkEvaluations();
  extensionInputs.length = 0;
  resetRecordReservationWork();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

// 1. Publish V1. 2. Isolate the pending command. 3. Rebuild V2. 4. Restore V1.
it('restores remote retained output without evaluation and evaluates a parallel release once', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect((await catalog.initialize()).result._tag).toBe('Success');
  const key = { systemId: getInstanceSystemId(), serviceName: 'reservations' };
  const service = `${key.systemId}/reservations`;
  const source = env.SERVICE_CHAIN.getByName(`sc_${service}`);
  const repo = env.SERVICE_VERSION_REPO.getByName(`svr_${service}/1`);
  const history = env.SERVICE_VERSION_CHAIN.getByName(`svc_${service}/1`);
  const parallelKey = { ...key, serviceVersion: 2 };
  const worker = env.REPLAY_PARALLEL_RELEASE;
  const parallel: Pick<IServiceVersionRepo, 'getRepoTableRows'> = {
    getRepoTableRows: input =>
      worker.getServiceVersionRepoTableRows(parallelKey, input),
  };
  // 1. Publish the original command and retain its external operations.
  const before = await readParallelEvaluations();
  const payload = {
    reservationId: 'rsv_rebuild',
    expiresAt: 60_000,
    mode: 'extend',
  };
  const command = {
    commandName: 'performReservationWork',
    contractVersion: 1,
    payload: JSON.stringify(payload),
    serviceName: key.serviceName,
    serviceVersion: 1,
    origin: 'direct' as const,
  };
  const refused = await source.admitDirectCommand({
    command: { ...command, serviceVersion: 2 },
  });
  expect(refused.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  const admitted = await Effect.runPromise(
    readRpcEnvelope(await source.admitDirectCommand({ command })),
  );
  expect(
    (await source.executeCommandsThrough(admitted.serviceIndex)).result._tag,
  ).toBe('Success');
  expect(extensionInputs).toEqual([]);
  const position = { serviceIndex: admitted.serviceIndex };
  const evaluated = await Effect.runPromise(
    readRpcEnvelope(await repo.readEvaluatedCommand(position)),
  );
  await expect
    .poll(() => history.getEvaluatedCommand(position))
    .toMatchObject({ result: { _tag: 'Success', success: evaluated } });
  await expect.poll(() => rows(repo, 'serviceVersionChainOutbox')).toEqual([]);
  const committed = await readMaterialization(repo);
  const external = await rows(source, 'externalOperationOutbox');
  expect(external).toHaveLength(2);
  expect(committed.resources).toMatchObject([{ expiresAt: 60_011 }]);
  expect(
    evaluated.operations.map(operation => operation.operationIndex),
  ).toEqual([0, 1, 2, 3, 4]);
  expect(reservationWorkEvaluations).toBe(1);

  const newCommandIds = vi.spyOn(shapeIds, 'makeIdFromAbbreviation');
  const providerRequests = recordReservationWorkRequests.length;

  // 2. Admit a second command beyond the finalized replay prefix.
  const pause = vi
    .spyOn(ServiceVersionRepo.prototype, 'executeCommandSubscriber', 'get')
    .mockImplementation(() => {
      throw new Error('Pause original execution beyond the replay prefix');
    });
  const pendingPayload = { ...payload, reservationId: 'rsv_two', mode: 'noop' };
  const pendingAdmission = await source.admitDirectCommand({
    command: { ...command, payload: JSON.stringify(pendingPayload) },
  });
  const pending = await Effect.runPromise(readRpcEnvelope(pendingAdmission));
  expect(
    (await repo.readEvaluatedCommand({ serviceIndex: pending.serviceIndex }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-committed-result-missing' },
  });
  expect((await source.executeCommand({ serviceIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: evaluated,
  });
  for (const serviceIndex of [0, 3]) {
    expect(
      (await source.executeCommand({ serviceIndex })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: {
        code:
          serviceIndex === 0
            ? 'service-execution-index-invalid'
            : 'service-execution-index-unavailable',
      },
    });
  }
  expect((await source.readReplayPage({ afterIndex: 0 })).result).toMatchObject(
    {
      _tag: 'Success',
      success: { lastIndex: 1, rows: [{ serviceIndex: 1, id: admitted.id }] },
    },
  );

  const request = {
    ...key,
    ...position,
    commandId: admitted.id,
    receivingServiceVersion: 2,
  };
  const mismatch = 'service-command-identity-mismatch';
  const sameRelease = 'service-replay-adapter-binding-invalid';
  for (const [name, change, code] of [
    ['System', { systemId: 'other' }, mismatch],
    ['Service', { serviceName: 'other' }, mismatch],
    ['zero', { serviceIndex: 0 }, 'service-replay-adapter-request-invalid'],
    ['missing command', { serviceIndex: 3 }, invalidSource],
    ['other command', { commandId: pending.id }, invalidSource],
    [
      'pending command',
      { serviceIndex: 2, commandId: pending.id },
      invalidSource,
    ],
    ['original release', { receivingServiceVersion: 1 }, sameRelease],
    ['unlisted', { receivingServiceVersion: 3 }, 'system-spec-not-accepted'],
  ] as const) {
    const { result } = await source.prepareServiceReplayInput({
      ...request,
      ...change,
    });
    expect(result, name).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(result, name).not.toHaveProperty('success');
  }

  // 3. V2 evaluates only the published prefix and omits external work.
  expect((await worker.catchupServiceCommands(parallelKey)).result._tag).toBe(
    'Success',
  );
  await expect
    .poll(
      async () =>
        (await worker.getServiceEvaluatedCommand(parallelKey, position)).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        ...admitted,
        serviceVersion: 1,
        outcome: evaluated.outcome,
        operations: [0, 2, 4].map(operationIndex => ({ operationIndex })),
      },
    });
  const published = (
    await worker.getServiceEvaluatedCommand(parallelKey, position)
  ).result;
  const rebuilt = await readMaterialization(parallel);
  expect(rebuilt.resources).toMatchObject([{ expiresAt: 60_020 }]);
  const observations = await readParallelEvaluations();
  expect(observations.evaluations).toBe(before.evaluations + 1);
  expect(
    observations.extensionInputs.slice(before.extensionInputs.length),
  ).toEqual([
    {
      commandId: admitted.id,
      hasCaller: false,
      hasNestedCommand: false,
      payload,
    },
  ]);

  // 4. Restore only V1 materialization with both histories intact.
  await runInDurableObject(repo, (_, { storage }) => storage.deleteAll());
  await evictDurableObject(repo);
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  expect(await readMaterialization(repo)).toEqual(committed);
  expect((await worker.catchupServiceCommands(parallelKey)).result._tag).toBe(
    'Success',
  );
  expect(reservationWorkEvaluations).toBe(1);
  expect(await readMaterialization(parallel)).toEqual(rebuilt);
  expect(await readParallelEvaluations()).toEqual(observations);
  expect(newCommandIds).not.toHaveBeenCalled();
  expect(recordReservationWorkRequests).toHaveLength(providerRequests);
  expect(await rows(source, 'externalOperationOutbox')).toEqual(external);
  expect((await history.getEvaluatedCommand(position)).result).toEqual({
    _tag: 'Success',
    success: evaluated,
  });
  expect(
    (await source.getServiceCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: pending.id, outcome: null },
  });
  expect(
    (await worker.getServiceEvaluatedCommand(parallelKey, position)).result,
  ).toEqual(published);

  // Reopen ServiceChain to clear the failed delivery’s in-memory cooldown.
  pause.mockRestore();
  await evictDurableObject(source);
  expect(
    (await source.executeCommandsThrough(pending.serviceIndex)).result._tag,
  ).toBe('Success');
  expect((await source.readReplayPage({ afterIndex: 1 })).result).toMatchObject(
    {
      _tag: 'Success',
      success: { lastIndex: 2, rows: [{ serviceIndex: 2, id: pending.id }] },
    },
  );
}, 20_000);

historical(
  'replays private Actor access and records an Actor-only reverse refusal',
  async () => {
    const { source } = await openServiceReservations();
    const older = Effect.runSync(
      getServiceVersionRepo({ key: { ...serviceKey, serviceVersion: 1 } }),
    );
    const model = getTableName(reservation.drizzleSchema);
    for (const [reservationId, station] of [
      ['rsv_remote', 'remote'],
      ['rsv_clerk', null],
    ] as const) {
      const claims = { identity: { selectionId: reservationId } };
      const admitted = await Effect.runPromise(
        readRpcEnvelope(
          await source.admitDirectCommand({
            command: {
              origin: 'direct',
              actorName: 'bookingClerk',
              actorVersion: 3,
              claims,
              commandName: 'bookClerkReservation',
              contractVersion: 1,
              serviceName: serviceKey.serviceName,
              serviceVersion: 2,
              payload: JSON.stringify({ reservationId, holdMillis: 7 }),
            },
          }),
        ),
      );
      const position = { serviceIndex: admitted.serviceIndex };
      const original = await Effect.runPromise(
        readRpcEnvelope(await source.executeCommand(position)),
      );
      const actorAccess = {
        _tag: 'Authorized',
        access: { station, note: null },
      };
      expect(original).toMatchObject({
        actorAccess,
        outcome: { _tag: 'Success' },
      });
      expect(
        (await older.catchupCommands(position.serviceIndex)).result._tag,
      ).toBe('Success');
      const { finalizedAt } = original.outcome;
      expect((await older.readEvaluatedCommand(position)).result).toMatchObject(
        {
          _tag: 'Success',
          success: {
            id: original.id,
            ...position,
            actorAccess,
            claims,
            operations: station
              ? []
              : [{ operationName: 'create', modelName: 'reservation' }],
            outcome: station
              ? {
                  _tag: 'Failure',
                  failure: { code: 'service-contract-unsupported' },
                  finalizedAt,
                }
              : original.outcome,
          },
        },
      );
      expect(await rows(older, model)).toMatchObject(
        station
          ? []
          : [{ id: reservationId, expiresAt: finalizedAt.getTime() + 7 }],
      );
      expect((await source.executeCommand(position)).result).toEqual({
        _tag: 'Success',
        success: original,
      });
    }
  },
  20_000,
);

it('replays private Actor access and a recorded denial from the pinned older Service release', async () => {
  expect(
    (await env.SYSTEM_REPO.getByName('system').initialize()).result._tag,
  ).toBe('Success');
  const source = Effect.runSync(getServiceChain({ key: serviceKey }));
  const worker = env.REPLAY_PARALLEL_RELEASE;
  for (const [reservationId, denied] of [
    ['rsv_denied', true],
    ['rsv_legacy', false],
  ] as const) {
    const admitted = await Effect.runPromise(
      readRpcEnvelope(
        await source.admitDirectCommand({
          command: {
            origin: 'direct',
            actorName: 'bookingClerk',
            actorVersion: 1,
            claims: { identity: { reservationId } },
            commandName: 'bookClerkReservation',
            contractVersion: 1,
            serviceName: serviceKey.serviceName,
            serviceVersion: 1,
            payload: JSON.stringify({ reservationId, holdMillis: 7 }),
          },
        }),
      ),
    );
    const position = { serviceIndex: admitted.serviceIndex };
    const original = await Effect.runPromise(
      readRpcEnvelope(await source.executeCommand(position)),
    );
    assert(original.origin === 'direct');
    expect(original).toMatchObject(
      denied
        ? {
            actorAccess: { _tag: 'ActorAccessDenied' },
            operations: [],
            outcome: {
              _tag: 'Failure',
              failure: { code: 'actor-access-denied' },
            },
          }
        : {
            actorAccess: { _tag: 'Authorized', access: { desk: null } },
            operations: [expect.objectContaining({ operationName: 'create' })],
            outcome: { _tag: 'Success' },
          },
    );
    if (denied) {
      expect(
        (
          await source.prepareServiceReplayInput({
            ...serviceKey,
            ...position,
            commandId: original.id,
            receivingServiceVersion: 2,
          })
        ).result,
      ).toEqual({ _tag: 'Success', success: { _tag: 'Denied' } });
    }
    expect(
      (await worker.catchupServiceCommands(serviceV2, position.serviceIndex))
        .result._tag,
    ).toBe('Success');
    await expect
      .poll(
        async () =>
          (await worker.getServiceEvaluatedCommand(serviceV2, position)).result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          id: original.id,
          ...position,
          actorAccess: original.actorAccess,
          operations: original.operations,
          outcome: original.outcome,
        },
      });
    const result = await worker.getServiceVersionRepoTableRows(serviceV2, {
      tableName: getTableName(reservation.drizzleSchema),
    });
    expect(result.result).toMatchObject({
      _tag: 'Success',
      success: {
        rows: denied
          ? []
          : [
              {
                id: reservationId,
                expiresAt: original.outcome.finalizedAt.getTime() + 7,
              },
            ],
      },
    });
  }
}, 20_000);

const actor = {
  actorName: 'operator',
  actorVersion: 1,
  claims: { identity: { userId: 'one' } },
  nodeId: 'node_original',
  sessionName: 'operator',
  sessionId: 'sesn_original',
  sessionIndex: 1,
  pushIndex: 1,
} as const;

const serviceKey = {
  systemId: getInstanceSystemId(),
  serviceName: 'reservations',
};
const serviceV2 = { ...serviceKey, serviceVersion: 2 };
const operatorKey = {
  ...serviceV2,
  actorName: actor.actorName,
  actorVersion: actor.actorVersion,
  projection: {},
};

async function openServiceReservations() {
  await runtime.runPromise(
    readRpcEnvelope(await env.SYSTEM_REPO.getByName('system').initialize()),
  );
  return {
    source: Effect.runSync(getServiceChain({ key: serviceKey })),
    repo: await openHistoricalRepo(),
  };
}

async function observeOperator(nodeId: string, serviceVersion = 2) {
  const key = { ...operatorKey, serviceVersion };
  const { claimsSchema, contracts, exposedModels } = operatorV1;
  const lock = makeServiceSessionLock({
    identity: makeIdentity({ userId: primitives.text() }),
    kind: 'service',
    ...key,
    sessionName: actor.sessionName,
    claimsSchema,
    models: exposedModels,
    modelNames: ['reservation'],
    contracts,
  });
  return observeServiceRecovery(
    await runtime.runPromise(
      forwardSessionSocket({
        request: new Request('https://actor/ws-service-session-commands', {
          headers: { Upgrade: 'websocket' },
        }),
        systemId: key.systemId,
        admission: {
          kind: 'serviceActor',
          projection: {},
          serviceName: key.serviceName,
          serviceVersion,
          nodeId: null,
          claims: actor.claims,
          serviceSessionLock: lock,
        },
      }),
    ),
    nodeId,
  );
}

const performReservationWorkInput = {
  ...actor,
  serviceName: serviceKey.serviceName,
  serviceVersion: 2,
  commandName: 'performReservationWork',
  contractVersion: 1,
};
const firstSlot = JSON.stringify({
  mode: 'externalExtension',
  reservationId: 'rsv_a',
  expiresAt: 7,
});
const sameSlot = JSON.stringify({
  mode: 'externalExtension',
  reservationId: 'rsv_b',
  expiresAt: 7,
});

historical.each([
  ['missing authorization decision', {}],
  [
    'contradictory scheduled provenance',
    { schedule: { key: 'scheduler', sourceIndex: 1 } },
  ],
  ['command ID', { id: 'cmd_other' }],
  ['position', { serviceIndex: 2 }],
  ['name', { serviceName: 'another' }],

  ['release', { serviceVersion: 1 }],
  ['payload', { payload: sameSlot }],
  [
    'finalization time',
    {
      outcome: {
        _tag: 'Success' as const,
        success: null,
        finalizedAt: new Date(0),
      },
    },
  ],
] as const)(
  'rejects a conflicting original Service %s after compaction',
  async (field, change) => {
    const { source, repo } = await openServiceReservations();
    using _session = await observeOperator(actor.nodeId);
    const admission = await source.admitFromServiceNode({
      commands: [{ ...performReservationWorkInput, payload: firstSlot }],
    });
    expect(admission.result._tag).toBe('Success');
    const position = { serviceIndex: 1 };
    const original = await runtime.runPromise(
      readRpcEnvelope(await source.executeCommand(position)),
    );
    assert(original.origin === 'session');
    await expect
      .poll(
        async () =>
          (await rows(source, 'finalizedPosition'))[0]?.compactedThroughIndex,
        { timeout: 4_000 },
      )
      .toBeGreaterThanOrEqual(position.serviceIndex);
    const get = ServiceVersionChain.prototype.getEvaluatedCommand;
    const read = vi
      .spyOn(ServiceVersionChain.prototype, 'getEvaluatedCommand')
      .mockImplementation(async function (this: ServiceVersionChain, props) {
        if (this.key.serviceVersion !== 2) return get.call(this, props);
        const { actorAccess: _actorAccess, ...withoutDecision } = original;
        return Effect.runPromise(
          makeWorkerRpcEnvelope(
            Effect.succeed(
              field === 'missing authorization decision'
                ? withoutDecision
                : { ...original, ...change },
            ),
          ),
        );
      });
    expect((await source.executeCommand(position)).result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code:
          field === 'missing authorization decision' ||
          field === 'contradictory scheduled provenance'
            ? 'service-evaluated-command-invalid'
            : 'service-command-identity-mismatch',
      },
    });
    read.mockRestore();
    expect((await repo.readEvaluatedCommand(position)).result).toEqual({
      _tag: 'Success',
      success: original,
    });
  },
);

/*
 * 1. Race two Sessions for one unique slot.
 * 2. Check atomic rollback at the losing position.
 * 3. Compare original recovery with the other release after compaction.
 * 4. Inspect both live Sessions.
 */
historical(
  'finalizes one Service slot conflict and resolves only the losing Session with its failure',
  async () => {
    const { source, repo } = await openServiceReservations();
    using first = await observeOperator(actor.nodeId);
    using second = await observeOperator('node_peer');
    // Hold dispatch so the Chain's outbox proves exactly which work survived.
    vi.spyOn(
      ServiceVersionRepo.prototype,
      'enqueueInvocation',
    ).mockResolvedValue(
      await Effect.runPromise(
        makeWorkerRpcEnvelope(
          Effect.fail(makeZerospinError('external-invocation-invalid')),
        ),
      ),
    );
    // 1 — Neither producer sees the other's result before submitting.
    const firstRequest = { ...performReservationWorkInput, payload: firstSlot };
    const secondRequest = {
      ...performReservationWorkInput,
      nodeId: 'node_peer',
      sessionId: 'sesn_peer' as const,
      payload: sameSlot,
    };
    const admissions = await Promise.all([
      source.admitFromServiceNode({ commands: [firstRequest] }),
      source.admitFromServiceNode({ commands: [secondRequest] }),
    ]);
    for (const reply of admissions) {
      expect(reply.result).toMatchObject({
        _tag: 'Success',
        success: [{ _tag: 'Admitted' }],
      });
    }
    expect((await source.executeCommandsThrough(2)).result).toMatchObject({
      _tag: 'Success',
    });
    // 2 — Only the earlier admission keeps its writes and outgoing work.
    const winner = await runtime.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand({ serviceIndex: 1 })),
    );
    const loser = await runtime.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand({ serviceIndex: 2 })),
    );
    expect(winner.outcome._tag).toBe('Success');
    assert(winner.origin === 'session' && loser.origin === 'session');
    const loserSlot = loser.nodeId === actor.nodeId ? 'slt_rsv_a' : 'slt_rsv_b';
    const conflict = {
      code: 'operation-unique-conflict',
      extra: {
        modelName: 'reservationSlot',
        operationName: 'create',
        resourceId: loserSlot,
      },
    };
    expect(loser).toMatchObject({
      outcome: {
        _tag: 'Failure',
        failure: conflict,
      },
      operations: [],
    });
    expect(await rows(source, 'externalOperationOutbox')).toMatchObject([
      { parentCommandId: winner.id },
    ]);
    const firstWon = winner.nodeId === actor.nodeId;
    const [winningSession, losingSession] = firstWon
      ? [first, second]
      : [second, first];
    const winnerId = firstWon ? 'rsv_a' : 'rsv_b';

    expect(await readMaterialization(repo)).toMatchObject({
      resources: [{ id: winnerId }],
      head: [
        { serviceIndex: 2, dispositionChainHash: loser.dispositionChainHash },
      ],
    });
    expect(await rows(repo, 'reservationSlot')).toMatchObject([
      { id: `slt_${winnerId}` },
    ]);

    // V1 has no unique slot constraint. Its successful replay must never
    // replace the failure returned by the V2 original to the submitting Node.
    const replay = Effect.runSync(
      getServiceVersionRepo({
        key: { ...serviceKey, serviceVersion: 1 },
      }),
    );
    expect((await replay.catchupCommands(2)).result._tag).toBe('Success');
    expect(
      (await replay.readEvaluatedCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { id: loser.id, outcome: { _tag: 'Success' } },
    });
    await expect
      .poll(() => rows(source, 'finalizedPosition'))
      .toMatchObject([{ compactedThroughIndex: 2 }]);
    expect((await source.executeCommand({ serviceIndex: 2 })).result).toEqual({
      _tag: 'Success',
      success: loser,
    });
    expect(
      (await source.getServiceCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      success: { id: loser.id, outcome: loser.outcome },
    });
    expect(
      (await source.readReplayPage({ afterIndex: 1, maxIndex: 2 })).result,
    ).toMatchObject({
      success: { rows: [{ id: loser.id, outcome: loser.outcome }] },
    });
    const startup = vi.spyOn(ServiceVersionRepo.prototype, 'onRepoStartup');
    const read = vi.spyOn(ServiceVersionRepo.prototype, 'readEvaluatedCommand');
    expect((await source.executeCommand({ serviceIndex: 2 })).result).toEqual({
      _tag: 'Success',
      success: loser,
    });
    expect(read).toHaveBeenCalledExactlyOnceWith({
      serviceIndex: 2,
      command: expect.objectContaining({ id: loser.id, serviceVersion: 2 }),
    });
    expect(startup).not.toHaveBeenCalled();
    startup.mockRestore();
    read.mockRestore();
    // 3 — A later command advances both Sessions past the private refusal.
    const next = await source.admitFromServiceNode({
      commands: [
        {
          ...performReservationWorkInput,
          sessionIndex: 2,
          pushIndex: 2,
          payload: JSON.stringify({
            mode: 'externalExtension',
            reservationId: 'rsv_next',
            expiresAt: 8,
          }),
        },
      ],
    });
    expect(next.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(3)).result._tag).toBe(
      'Success',
    );
    expect(
      (await repo.readEvaluatedCommand({ serviceIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { _tag: 'Success' } },
    });
    expect(await losingSession.readPushResolutions(3)).toContainEqual(
      expect.objectContaining({
        id: loser.id,
        pushIndex: 1,
        outcome: expect.objectContaining({
          _tag: 'Failure',
          failure: expect.objectContaining(conflict),
        }),
      }),
    );
    const winningResolutions = await winningSession.readPushResolutions(3);
    expect(winningResolutions).toContainEqual(
      expect.objectContaining({
        id: winner.id,
        pushIndex: 1,
        outcome: winner.outcome,
      }),
    );
    expect(winningResolutions.some(row => row.id === loser.id)).toBe(false);
  },
  20_000,
);

/*
 * 1. Commit both commands on V1.
 * 2. Replay them under stricter V2 constraints.
 * 3. Check the original outcome and private resolutions.
 */
historical(
  'keeps the V1 Service success private when V2 rejects its replay',
  async () => {
    const { source, repo } = await openServiceReservations();
    using origin = await observeOperator(actor.nodeId, 1);
    using receiving = await observeOperator('node_receiving');
    // 1 — V1 allows both reservations.
    const command = { ...performReservationWorkInput, serviceVersion: 1 };
    const admissions = await source.admitFromServiceNode({
      commands: [
        { ...command, payload: firstSlot },
        { ...command, sessionIndex: 2, pushIndex: 2, payload: sameSlot },
      ],
    });
    expect(admissions.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    const position = { serviceIndex: 2 };
    const original = await runtime.runPromise(
      readRpcEnvelope(await source.getServiceCommand(position)),
    );
    assert(original?.origin === 'session');
    expect(original.outcome?._tag).toBe('Success');

    // 2 — V2 applies its own unique key when catching up.
    expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
    const evaluated = await runtime.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand(position)),
    );
    expect(evaluated).toMatchObject({
      id: original.id,
      operations: [],
      outcome: {
        finalizedAt: original.outcome?.finalizedAt,
        _tag: 'Failure',
        failure: { code: 'operation-unique-conflict' },
      },
    });
    expect(await readMaterialization(repo)).toMatchObject({
      resources: [{ id: 'rsv_a' }],
      head: [
        {
          serviceIndex: 2,
          dispositionChainHash: evaluated.dispositionChainHash,
        },
      ],
    });

    // 3 — Only V1 returns the two original resolutions.
    expect((await source.getServiceCommand(position)).result).toEqual({
      _tag: 'Success',
      success: original,
    });
    expect(await origin.readPushResolutions(2)).toMatchObject([
      { pushIndex: 1, outcome: { _tag: 'Success' } },
      { id: original.id, pushIndex: 2, outcome: { _tag: 'Success' } },
    ]);
    expect(await receiving.readPushResolutions(2)).toEqual([]);
  },
  20_000,
);

historical(
  'leaves the admitted Service command pending when the publication insert fails',
  async () => {
    const { source, repo } = await openServiceReservations();
    await runInDurableObject(repo, ({ db }) => {
      db.run(sql`CREATE TRIGGER reject_publication BEFORE INSERT ON serviceVersionChainOutbox
      BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: serviceVersionChainOutbox.serviceIndex'); END`);
    });
    const reply = await source.admitFromServiceNode({
      commands: [{ ...performReservationWorkInput, payload: firstSlot }],
    });
    expect(reply.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-original-execution-defect' },
    });
    expect(
      (await source.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: null, nodeId: actor.nodeId },
    });
    expect(await readMaterialization(repo)).toEqual({
      head: [],
      resources: [],
    });
    expect(await rows(repo, 'serviceVersionChainOutbox')).toEqual([]);
    expect(await rows(source, 'externalOperationOutbox')).toEqual([]);
  },
);

const replaySystem = makeSystem({
  name: 'historical-replay-domain',
  aggregates: {},
  services: { reservations: { releases: { 2: historicalReservationsV2 } } },
});
const retained = {
  id: 'cmd_historical_materialization',
  commandName: 'createReservation',
  contractVersion: 1,
  serviceName: 'reservations',
  serviceVersion: 1,
  serviceIndex: 1,
  origin: 'direct',
  payload: JSON.stringify({ reservationId: 'rsv_historical', expiresAt: 7 }),
  outcome: {
    _tag: 'Success',
    success: null,
    finalizedAt: new Date(1_000),
  },
} as const;

const historicalInput = prepareServiceReplaySource(historicalReservationsV1, {
  command: retained,
  receivingActorVersion: 2,
  receivingContractVersion: 3,
});
if (historicalInput._tag === 'Failure') {
  throw new Error(Cause.pretty(historicalInput.cause));
}

async function openHistoricalRepo() {
  const repo = env.SERVICE_VERSION_REPO.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(serviceV2)),
  );
  await repo.awaitStartup();
  return repo;
}

historical(
  'materializes retained V1 through omitted V2 codecs into the execution release',
  async () => {
    const { reservations } = makeSystemSpec({ system: replaySystem }).services;
    expect(Object.keys(reservations?.releases ?? {})).toEqual(['2']);
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const { db, schema, key, dbConfig, repoAlarms } = repo;
      const evaluated = await runtime.runPromise(
        materializeCommandTx(db, {
          commitWithRecovery: repoAlarms.commitWithRecovery,
          row: retained,
          preparedReplayInput: historicalInput.value,
          serviceRelease: historicalReservationsV2,
          key,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, replaySystem)),
      );
      if (!evaluated) expect.fail('Historical materialization was skipped');
      expect(db.select().from(reservation.drizzleSchema).all()).toMatchObject([
        { id: 'rsv_historical', expiresAt: 12 },
      ]);
      expect(db.select().from(schema.materializationHead).all()).toEqual([
        {
          singletonId: 1,
          serviceIndex: 1,
          dispositionChainHash: evaluated.dispositionChainHash,
        },
      ]);
      const row = db.select().from(schema.serviceVersionChainOutbox).get();
      const output = await runtime.runPromise(
        dbConfig.tables.serviceVersionChainOutbox
          .decodeRow(row)
          .pipe(Effect.flatMap(decodeServiceEvaluatedCommandRow)),
      );
      expect(output).toEqual(evaluated);
      const create = {
        modelName: 'reservation',
        modelVersion: 1,
        operationName: 'create',
      };
      expect(output).toMatchObject({ ...retained, operations: [create] });
    });
  },
);

historical(
  'stops restoration on a conflicting create without replacing retained output',
  async () => {
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const { db, key, repoAlarms, schema } = repo;
      const replay = {
        key,
        commitWithRecovery: repoAlarms.commitWithRecovery,
        serviceRelease: historicalReservationsV2,
        mode: 'replay',
      } as const;
      const first = await runtime.runPromise(
        materializeCommandTx(db, {
          ...replay,
          row: retained,
          preparedReplayInput: historicalInput.value,
          retainedCommand: null,
        }).pipe(Effect.provideService(System, replaySystem)),
      );
      if (!first) expect.fail('Expected a committed reservation');
      const row = { ...retained, id: 'cmd_restore' as const, serviceIndex: 2 };
      const retainedCommand = {
        ...row,
        operations: first.operations,
        dispositionChainHash: advanceDispositionChainHash({
          previousDispositionChainHash: first.dispositionChainHash,
          serviceIndex: row.serviceIndex,
          commandId: row.id,
          outcome: row.outcome,
        }),
      };
      const before = db.select().from(schema.serviceVersionChainOutbox).all();
      const exit = await runtime.runPromise(
        materializeCommandTx(db, { ...replay, row, retainedCommand }).pipe(
          Effect.exit,
        ),
      );
      if (exit._tag !== 'Failure') expect.fail('Restored conflicting output');
      expect(exit.cause.reasons, Cause.pretty(exit.cause)).toMatchObject([
        { _tag: 'Fail', error: { code: 'operation-unique-conflict' } },
      ]);
      expect(db.select().from(schema.materializationHead).get()).toMatchObject({
        serviceIndex: 1,
        dispositionChainHash: first.dispositionChainHash,
      });
      expect(db.select().from(schema.serviceVersionChainOutbox).all()).toEqual(
        before,
      );
      expect(db.select().from(reservation.drizzleSchema).all()).toMatchObject([
        { id: 'rsv_historical', expiresAt: 12 },
      ]);
    });
  },
);

const originalSystem = makeSystem({
  ...replaySystem,
  services: { reservations: { releases: { 2: extendedReservationsV2 } } },
});

historical.each([
  {
    name: 'does not reinterpret pre-extension history',
    release: historicalReservationsV1,
    expected: [],
  },
  {
    name: 'passes adapted input to the existing extension',
    release: extendedReservationsV1,
    expected: [
      {
        commandId: retained.id,
        hasCaller: false,
        hasNestedCommand: false,
        payload: { reservationId: 'rsv_historical', expiresAt: 12 },
      },
    ],
  },
])('replay $name', async ({ release, expected }) => {
  const prepared = prepareServiceReplaySource(release, {
    command: retained,
    receivingActorVersion: 2,
    receivingContractVersion: 3,
  });
  if (prepared._tag === 'Failure') {
    expect.fail(Cause.pretty(prepared.cause));
  }
  expect(prepared.value).toMatchObject({
    sourceHasExtension: expected.length === 1,
  });
  await runInDurableObject(await openHistoricalRepo(), async repo => {
    const { db, key, repoAlarms } = repo;
    const evaluated = await runtime.runPromise(
      materializeCommandTx(db, {
        commitWithRecovery: repoAlarms.commitWithRecovery,
        row: retained,
        key,
        serviceRelease: extendedReservationsV2,
        mode: 'replay',
        retainedCommand: null,
        preparedReplayInput: prepared.value,
      }),
    );
    expect(evaluated?.outcome).toEqual(retained.outcome);
    expect(extensionInputs).toEqual(expected);
    expect(db.select().from(reservation.drizzleSchema).all()).toMatchObject([
      { id: 'rsv_historical', expiresAt: 12 },
    ]);
  });
});

historical(
  'uses the original extension input without replay adaptation',
  async () => {
    const command = {
      ...retained,
      contractVersion: 3,
      serviceVersion: 2,
      outcome: null,
    };
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const { db, key, repoAlarms } = repo;
      const evaluated = await runtime.runPromise(
        materializeCommandTx(db, {
          commitWithRecovery: repoAlarms.commitWithRecovery,
          row: command,
          key,
          serviceRelease: extendedReservationsV2,
          mode: 'original',
        }).pipe(Effect.provideService(System, originalSystem)),
      );
      expect(evaluated?.outcome._tag).toBe('Success');
      expect(extensionInputs).toEqual([
        {
          commandId: command.id,
          hasCaller: false,
          hasNestedCommand: false,
          payload: { reservationId: 'rsv_historical', expiresAt: 7 },
        },
      ]);
    });
  },
);

historical.each([
  ['position', { serviceIndex: 2 }],
  ['command', { id: 'cmd_other' }],
  ['checkpoint', { dispositionChainHash: '0'.repeat(64) }],
] as const)(
  'rejects a mismatched retained %s before restoring state',
  async (_, change) => {
    const retainedCommand = {
      ...retained,
      operations: [],
      dispositionChainHash: advanceDispositionChainHash({
        previousDispositionChainHash: genesisDispositionChainHash(),
        serviceIndex: 1,
        commandId: retained.id,
        outcome: retained.outcome,
      }),
      ...change,
    };
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const { db, key, repoAlarms, schema } = repo;
      const exit = await runtime.runPromise(
        materializeCommandTx(db, {
          commitWithRecovery: repoAlarms.commitWithRecovery,
          row: retained,
          key,
          serviceRelease: historicalReservationsV2,
          mode: 'replay',
          retainedCommand,
        }).pipe(Effect.exit),
      );
      const code = 'service-replay-history-mismatch';
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ _tag: 'Fail', error: { code } }] },
      });
      expect(db.select().from(schema.materializationHead).all()).toEqual([]);
      expect(db.select().from(schema.serviceVersionChainOutbox).all()).toEqual(
        [],
      );
      expect(db.select().from(reservation.drizzleSchema).all()).toEqual([]);
    });
  },
);

historical.each([
  ['Service name', { serviceName: 'other' }, invalidSource],
  ['Service version', { serviceVersion: 2 }, invalidSource],
  ['contract name', { commandName: 'unknown' }, invalidSource],
  ['contract version', { contractVersion: 2 }, invalidSource],
  [
    'external contract',
    { commandName: 'recordReservationWork' },
    invalidSource,
  ],
  [
    'Actor name',
    { ...actor, actorName: 'auditor' },
    'command-admission-grant-invalid',
  ],
  [
    'Actor version',
    { ...actor, actorVersion: 2 },
    'command-admission-grant-invalid',
  ],
  [
    'Actor grant',
    { ...actor, commandName: 'recordReservationObservation' },
    'command-admission-grant-invalid',
  ],
  [
    'missing Actor identity',
    { ...actor, claims: {} },
    'service-command-claims-invalid',
  ],
  [
    'authored Actor claims',
    {
      ...actor,
      claims: { ...actor.claims, claims: { department: 'billing' } },
    },
    'service-command-claims-invalid',
  ],
  ['payload', { payload: '{' }, 'decode-command-payload-failed'],
] as const)('refuses an invalid replay source: %s', (_, change, code) => {
  const prepared = prepareServiceReplaySource(historicalReservationsV1, {
    command:
      'nodeId' in change
        ? {
            ...retained,
            ...change,
            origin: 'session',
            actorAccess: { _tag: 'Authorized', access: {} },
          }
        : { ...retained, ...change },
    receivingActorVersion: 2,
    receivingContractVersion: 3,
  });
  expect(prepared).toMatchObject({
    _tag: 'Failure',
    cause: { reasons: [{ _tag: 'Fail', error: { code } }] },
  });
});

const employee = {
  origin: 'direct',
  actorName: 'employee',
  actorVersion: 1,
  // The verified credential was valid at execution and expired before replay.
  claims: { ...actor.claims, expiresAt: 2_000 },
} as const;

const preferenceSystem = makeSystem({
  name: 'preferences',
  aggregates: {},
  services: { reservations: { releases: { 1: historicalReservationsV1 } } },
});

historical.each([
  {
    name: 'local employee',
    local: true,
    showReservations: false,
    showName: false,
    supported: true,
  },
  {
    name: 'unused selection',
    local: false,
    showReservations: false,
    showName: false,
    supported: true,
  },
  {
    name: 'reservation selection',
    local: false,
    showReservations: true,
    showName: false,
    supported: false,
  },
  {
    name: 'write selection',
    local: false,
    book: true,
    showReservations: false,
    showName: false,
    supported: false,
  },
  {
    name: 'guard access field',
    local: false,
    showReservations: false,
    showName: true,
    supported: false,
  },
])(
  'resolves unrecorded employee preferences on consumption ($name)',
  async ({ local, book = false, showReservations, showName, supported }) => {
    const row = {
      ...retained,
      ...employee,
      actorAccess: { _tag: 'Authorized', access: { department: 'billing' } },
      commandName: 'preferences',
      payload: JSON.stringify({ book, showReservations, showName }),
    } as const;
    const prepared = prepareServiceReplaySource(historicalReservationsV1, {
      command: row,
      receivingContractVersion: 2,
      receivingActorVersion: 3,
    });
    assert(prepared._tag === 'Success');
    const requests = recordReservationWorkRequests.length;
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const evaluated = await runtime.runPromise(
        materializeCommandTx(repo.db, {
          commitWithRecovery: repo.repoAlarms.commitWithRecovery,
          row,
          preparedReplayInput: local ? undefined : prepared.value,
          serviceRelease: historicalReservationsV2,
          key: repo.key,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(
          Effect.provideService(
            System,
            local ? preferenceSystem : replaySystem,
          ),
        ),
      );
      expect(evaluated).toMatchObject({
        ...row,
        operations: [],
        outcome: supported
          ? { _tag: 'Success', success: 'one' }
          : {
              _tag: 'Failure',
              failure: { code: 'service-contract-unsupported' },
            },
      });
      expect(
        repo.db.select().from(repo.schema.materializationHead).get(),
      ).toMatchObject({ serviceIndex: 1 });
      expect(repo.db.select().from(reservation.drizzleSchema).all()).toEqual(
        [],
      );
    });
    expect(authenticate).not.toHaveBeenCalled();
    expect(authorize).not.toHaveBeenCalled();
    expect(recordReservationWorkRequests).toHaveLength(requests);
  },
);

historical(
  'holds Service progress when prepared historical Actor facts are missing',
  async () => {
    const row = {
      ...retained,
      ...employee,
      actorVersion: 3,
      serviceVersion: 2,
      contractVersion: 2,
      actorAccess: {
        _tag: 'Authorized',
        access: { team: 'billing', name: 'Alice' },
      },
      claims: {
        identity: { employeeId: 'one', organizationId: 'rsv_red' },
      },
      commandName: 'preferences',
      payload: JSON.stringify({
        employeeId: 'one',
        book: false,
        showReservations: false,
        showName: false,
      }),
    } as const;
    const prepared = prepareServiceReplaySource(historicalReservationsV2, {
      command: row,
      receivingContractVersion: 1,
      receivingActorVersion: 1,
    });
    assert(prepared._tag === 'Success' && prepared.value._tag === 'Prepared');
    assert(prepared.value.downFacts);
    const preparedReplayInput = { ...prepared.value, downFacts: null };
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const exit = await runtime.runPromise(
        materializeCommandTx(repo.db, {
          commitWithRecovery: repo.repoAlarms.commitWithRecovery,
          row,
          preparedReplayInput,
          serviceRelease: historicalReservationsV1,
          key: { ...repo.key, serviceVersion: 1 },
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, replaySystem), Effect.exit),
      );
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'actor-facts-adapter-missing' } },
          ],
        },
      });
      expect(
        repo.db.select().from(repo.schema.materializationHead).all(),
      ).toEqual([]);
      expect(
        repo.db.select().from(repo.schema.serviceVersionChainOutbox).all(),
      ).toEqual([]);
    });
  },
);

historical.each(['pinned', 'local'] as const)(
  'upgrades the Actor identity before downgrading the Service payload (%s)',
  async placement => {
    const receivingActor = upgradeActor({
      from: employeeV3,
      authentication: {
        ...employeeV3.authentication,
        identity: makeIdentity({
          ...employeeV3.authentication.identity,
          userId: primitives.text(),
        }),
      },
      up: {
        identity: ({ employeeId, organizationId }) => ({
          employeeId,
          organizationId,
          userId: employeeId,
        }),
      },
      contracts: { preferences: preferencesV1 },
      guards: {
        preferences: ({ access }) =>
          Effect.gen(function* () {
            expect(yield* access.team).toBe('billing');
          }),
      },
    });
    const receivingRelease = upgradeService({
      rebuildFrom: historicalReservationsV2,
      version: 3,
      actors: { employee: receivingActor },
      models: {
        employeePreference: historicalReservationsV1.models.employeePreference,
      },
      extensions: {
        preferences: historicalReservationsV1.extensions.preferences,
      },
    });
    const row = {
      ...retained,
      ...employee,
      actorVersion: 3,
      serviceVersion: 2,
      contractVersion: 2,
      actorAccess: {
        _tag: 'Authorized',
        access: { team: 'billing', name: 'Alice' },
      },
      claims: {
        identity: { employeeId: 'one', organizationId: 'rsv_red' },
      },
      commandName: 'preferences',
      payload: JSON.stringify({
        employeeId: 'one',
        book: false,
        showReservations: false,
        showName: false,
      }),
    } as const;
    const localSystem = makeSystem({
      name: 'mixed-service-replay',
      aggregates: {},
      services: {
        reservations: {
          releases: { 2: historicalReservationsV2, 3: receivingRelease },
        },
      },
    });
    const request = {
      command: row,
      receivingActorVersion: receivingActor.version,
      receivingContractVersion: preferencesV1.version,
    };
    let preparedReplayInput: IPreparedServiceReplayInput | undefined;
    let preparedReceivingFacts:
      | Effect.Success<ReturnType<typeof receivingActorFacts>>
      | undefined;
    if (placement === 'pinned') {
      const original = prepareServiceReplaySource(
        historicalReservationsV2,
        request,
      );
      assert(original._tag === 'Success');
      assert(original.value._tag === 'AwaitingReceivingIdentity');
      preparedReceivingFacts = Effect.runSync(
        receivingActorFacts({
          actor: receivingActor,
          fromVersion: row.actorVersion,
          original: original.value.actorClaims,
          originalAccess: row.actorAccess.access,
        }),
      );
      assert(preparedReceivingFacts.identity);
      const receivingIdentity = prepareFactFields(
        preparedReceivingFacts.identity,
      );
      expect(receivingIdentity).toEqual({
        employeeId: { value: 'one' },
        organizationId: { value: 'rsv_red' },
        userId: { value: 'one' },
      });
      const adapted = prepareServiceReplaySource(historicalReservationsV2, {
        ...request,
        receivingIdentity,
      });
      assert(adapted._tag === 'Success');
      assert(adapted.value._tag === 'Prepared');
      preparedReplayInput = adapted.value;
    }
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const evaluated = await runtime.runPromise(
        materializeCommandTx(repo.db, {
          commitWithRecovery: repo.repoAlarms.commitWithRecovery,
          row,
          preparedReplayInput,
          preparedReceivingFacts,
          serviceRelease: receivingRelease,
          key: { ...repo.key, serviceVersion: receivingRelease.version },
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, localSystem)),
      );
      expect(evaluated).toMatchObject({
        operations: [],
        outcome: { _tag: 'Success', finalizedAt: row.outcome.finalizedAt },
      });
    });
  },
);

historical(
  'rejects invalid adapted employee preferences even with an unrecorded name',
  async () => {
    const row = {
      ...retained,
      ...employee,
      actorAccess: { _tag: 'Authorized', access: { department: '' } },
      commandName: 'preferences',
      payload: JSON.stringify({
        book: false,
        showReservations: false,
        showName: false,
      }),
    } as const;
    await runInDurableObject(await openHistoricalRepo(), async repo => {
      const exit = await runtime.runPromise(
        materializeCommandTx(repo.db, {
          commitWithRecovery: repo.repoAlarms.commitWithRecovery,
          row,
          serviceRelease: historicalReservationsV2,
          key: repo.key,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, preferenceSystem), Effect.exit),
      );
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            {
              _tag: 'Fail',
              error: { code: 'actor-facts-adapter-output-invalid' },
            },
          ],
        },
      });
      expect(
        repo.db.select().from(repo.schema.materializationHead).all(),
      ).toEqual([]);
      expect(
        repo.db.select().from(repo.schema.serviceVersionChainOutbox).all(),
      ).toEqual([]);
      expect(repo.db.select().from(reservation.drizzleSchema).all()).toEqual(
        [],
      );
    });
  },
);
