import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { materializeCommandTx } from '@zerospin/owner-release-worker/ServiceVersionRepo/materializeCommandTx';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import * as shapeIds from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { getTableName } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import type { IOwnerReleaseWorkerBinding } from '../../src/ownerOperations/ownerReleaseWorkerBindings.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { prepareServiceReplaySource } from '../../src/serviceReplayAdapter/prepareServiceReplaySource.ts';
import { decodeServiceEvaluatedCommandRow } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import type { IServiceVersionRepo } from '../../src/ServiceVersionRepo/types.ts';
import {
  reservationWorkEvaluations,
  resetReservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationWorkRequests,
  resetRecordReservationWork,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import { extendedReservationsV1 } from './extendedReservationsV1.ts';
import { extendedReservationsV2 } from './extendedReservationsV2.ts';
import { historicalReservationsV1 } from './historicalReservationsV1.ts';
import { historicalReservationsV2 } from './historicalReservationsV2.ts';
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
    kind: 'system' as const,
  };
  const admitted = await Effect.runPromise(
    readRpcEnvelope(await source.admitDirectSystemCommand({ command })),
  );
  expect(
    (await source.executeCommandsThrough(admitted.serviceIndex)).result._tag,
  ).toBe('Success');
  expect(extensionInputs).toEqual([]);
  const position = { serviceIndex: admitted.serviceIndex };
  const evaluated = await Effect.runPromise(
    readRpcEnvelope(await repo.awaitEvaluatedCommand(position)),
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
  vi.spyOn(
    ServiceVersionRepo.prototype,
    'executeCommandSubscriber',
    'get',
  ).mockImplementation(() => {
    throw new Error('Pause original execution beyond the replay prefix');
  });
  const pendingPayload = { ...payload, reservationId: 'rsv_two', mode: 'noop' };
  const pendingAdmission = await source.admitDirectSystemCommand({
    command: { ...command, payload: JSON.stringify(pendingPayload) },
  });
  const pending = await Effect.runPromise(readRpcEnvelope(pendingAdmission));
  using fanout = await source.replayCommandsFanout;
  expect((await fanout.getPage({ afterIndex: 0 })).result).toMatchObject({
    _tag: 'Success',
    success: { lastIndex: 1, rows: [{ serviceIndex: 1, id: admitted.id }] },
  });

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
      kind: 'system',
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
}, 20_000);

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
  kind: 'system',
  payload: JSON.stringify({ reservationId: 'rsv_historical', expiresAt: 7 }),
  outcome: {
    result: { _tag: 'Success', success: null },
    finalizedAt: new Date(1_000),
  },
} as const;

const historicalRepo = () =>
  env.SERVICE_VERSION_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/2`,
  );

historical(
  'materializes retained V1 through omitted V2 codecs into the execution release',
  async () => {
    const { reservations } = makeSystemSpec({ system: replaySystem }).services;
    expect(Object.keys(reservations?.releases ?? {})).toEqual(['2']);
    await runInDurableObject(historicalRepo(), async repo => {
      const { db, schema, key, dbConfig, repoAlarms } = repo;
      const evaluated = await runtime.runPromise(
        materializeCommandTx(db, {
          commitWithRecovery: repoAlarms.commitWithRecovery,
          row: retained,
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
        kind: 'system',
        hasNestedCommand: false,
        payload: { reservationId: 'rsv_historical', expiresAt: 12 },
      },
    ],
  },
])('replay $name', async ({ release, expected }) => {
  const prepared = prepareServiceReplaySource(release, {
    command: retained,
    receivingContractVersion: 3,
    finalizedAt: retained.outcome.finalizedAt,
  });
  if (prepared._tag === 'Failure') {
    expect.fail(Cause.pretty(prepared.cause));
  }
  expect(prepared.value).toMatchObject({
    sourceHasExtension: expected.length === 1,
  });
  await runInDurableObject(historicalRepo(), async repo => {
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
    await runInDurableObject(historicalRepo(), async repo => {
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
      expect(evaluated?.outcome.result._tag).toBe('Success');
      expect(extensionInputs).toEqual([
        {
          commandId: command.id,
          kind: 'system',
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
    await runInDurableObject(historicalRepo(), async repo => {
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

const actor = {
  kind: 'actor',
  actorName: 'operator',
  actorVersion: 1,
  claims: { userId: 'one', department: 'billing' },
  nodeId: 'node_original',
  sessionName: 'operator',
  pushIndex: 1,
} as const;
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
    'claims required',
    { commandName: 'requiresClaims', payload: '{}' },
    invalidSource,
  ],
  ['Actor name', { ...actor, actorName: 'auditor' }, invalidSource],
  ['Actor version', { ...actor, actorVersion: 2 }, invalidSource],
  ['Actor grant', { ...actor, commandName: 'requiresClaims' }, invalidSource],
  ['Actor claims', { ...actor, claims: {} }, 'service-command-claims-invalid'],
  ['payload', { payload: '{' }, 'decode-command-payload-failed'],
] as const)('refuses an invalid replay source: %s', (_, change, code) => {
  const prepared = prepareServiceReplaySource(historicalReservationsV1, {
    command: { ...retained, ...change },
    receivingContractVersion: 3,
    finalizedAt: retained.outcome.finalizedAt,
  });
  expect(prepared).toMatchObject({
    _tag: 'Failure',
    cause: { reasons: [{ _tag: 'Fail', error: { code } }] },
  });
});
