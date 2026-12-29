import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { ExternalOperationPositionSchema } from '@zerospin/core/contracts/CommandSchema';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { encodeOperation } from '@zerospin/core/contracts/encodeAppliedOperation';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { OwnerReleaseIdentitySchema } from '@zerospin/core/system/ownerReleaseDeployment';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { ContractError, makeZerospinError } from '@zerospin/error';
import * as aggregateFinalization from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommandRows';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import * as shapeIds from '@zerospin/shapes';
import { primitives } from '@zerospin/shapes';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { getTableName, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Canonical replay observes the actual Game provider.
import { ChooseComputerMove } from '../../../../examples/tic-tac-toe/src/chooseComputerMove.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Canonical replay freezes the actual Game external declaration.
import { playExternalOMoveDefinitionV1 } from '../../../../examples/tic-tac-toe/src/contracts/playExternalOMoveDefinitionV1.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Replay decodes the example's actual evolved saved-position schema.
import { SavedPositionContentV2 } from '../../../../examples/tic-tac-toe/src/savedPositionV2.ts';
import { admitExternalContinuation } from '../../src/AggregateChain/admitExternalContinuation.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import type { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import type { IAdmittedAggregateCommand } from '../../src/AggregateChain/types.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { prepareAggregateReplaySource } from '../../src/aggregateReplayAdapter/prepareAggregateReplaySource.ts';
import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
import {
  decodeAggregateEvaluatedCommandRow,
  type IEvaluatedAggregateCommand,
} from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import { prepareAggregateExternalOperation } from '../../src/externalOperations/prepareExternalOperation.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { forwardSessionSocket } from '../../src/SystemRepo/handleFetch/forwardSessionSocket.ts';
import { observeSessionCommands } from '../observeSessionCommands.ts';
import { isWorkerdProject, testIn } from '../workerdProject.ts';

import { accountV2 } from './accountV2.ts';
import { readAggregateExternalAttempts } from './aggregateExternalProbeControls.ts';
import { bookerV1 } from './bookerV1.ts';
import type { GameReplayWriter } from './gameReplayWriter.ts';
import { payment } from './paymentV1.ts';
import { accountV1 as replaySource } from './replay/accountV1.ts';
import { accountV2 as aggregateRelease } from './replay/accountV2.ts';
import { payloadAdapter } from './replay/adaptPayloadV2.ts';
import { authenticate, authorize } from './replay/memberV1.ts';
import { program as replayProgram } from './replay/program.ts';
import { teamV1 } from './replay/teamV1.ts';
import { teamV2 } from './replay/teamV2.ts';
import config, {
  pinnedOlderConfig,
  pinnedStableConfig,
  system,
} from './system.ts';

const testPinnedOwners = testIn('aggregate-adapter-failures-pinned');
const testGameReplay = testIn('aggregate-adapter-game-replay');
const testFinishedGame = testIn('aggregate-adapter-game-finished');
const testAccountV1 = testIn('aggregate-adapter-account-v1');
const testAccountV2 = testIn('aggregate-adapter-account-v2');
const describeOutbox = isWorkerdProject('aggregate-adapter-failures')
  ? describe
  : undefined;

const operationPosition = Schema.decodeUnknownSync(
  ExternalOperationPositionSchema,
);

declare global {
  namespace Cloudflare {
    interface Env {
      GAME_REPLAY_WRITER: DurableObjectNamespace<GameReplayWriter>;
      PINNED_SYSTEM_REPO: IDORepoNamespaces['SYSTEM_REPO'];
      PINNED_AGGREGATE_CHAIN: IDORepoNamespaces['AGGREGATE_CHAIN'];
      PINNED_OLDER_AGGREGATE_VERSION_CHAIN: IDORepoNamespaces['AGGREGATE_VERSION_CHAIN'];
      PINNED_NEWER_AGGREGATE_VERSION_CHAIN: IDORepoNamespaces['AGGREGATE_VERSION_CHAIN'];
      PINNED_SERVICE_CHAIN: IDORepoNamespaces['SERVICE_CHAIN'];
      PINNED_OLDER_REPO: IDORepoNamespaces['AGGREGATE_VERSION_REPO'];
      PINNED_NEWER_REPO: IDORepoNamespaces['AGGREGATE_VERSION_REPO'];
      PINNED_OLDER_OWNER: Fetcher & {
        getOwnerReleaseIdentity(): Promise<unknown>;
      };
      PINNED_NEWER_OWNER: Fetcher & {
        getOwnerReleaseIdentity(): Promise<unknown>;
      };
      PINNED_PROVIDER: R2Bucket;
    }
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  replayProgram.mockClear();
  await reset();
});

const recovery = { timeout: 5_000 };
const release = { aggregateName: 'account', aggregateVersion: 1 };
const success = { _tag: 'Success' };

beforeEach(async () => {
  if (!isWorkerdProject('aggregate-adapter-failures-pinned')) {
    await Effect.runPromise(
      readRpcEnvelope(
        await env.SYSTEM_REPO.getByName('system').registerSystemSpec({
          spec: makeSystemSpec({ system }),
        }),
      ),
    );
  }
});

const checkout = {
  aggregateName: 'checkout',
  aggregateId: 'acc_pinned_payment',
  aggregateVersion: 2,
} as const;

async function pinnedCheckout() {
  const systemId = getInstanceSystemId();
  const { aggregateId, aggregateName } = checkout;
  const key = { systemId, aggregateName, aggregateId };
  const path = `${systemId}/${aggregateId}/${aggregateName}`;
  const olderSystem = pinnedOlderConfig().system;
  const pinnedSystem = pinnedStableConfig().system;
  const systemRepo = env.PINNED_SYSTEM_REPO.getByName('system');
  for (const spec of [
    makeSystemSpec({ system: olderSystem }),
    makeSystemSpec({ system: pinnedSystem }),
  ]) {
    await Effect.runPromise(
      readRpcEnvelope(await systemRepo.registerSystemSpec({ spec })),
    );
  }
  await Effect.runPromise(readRpcEnvelope(await systemRepo.initialize()));
  const chain = env.PINNED_AGGREGATE_CHAIN.getByName('ac_' + path);
  const older = env.PINNED_OLDER_REPO.getByName('avr_' + path + '/1');
  const newer = env.PINNED_NEWER_REPO.getByName('avr_' + path + '/2');
  const olderHistory = env.PINNED_OLDER_AGGREGATE_VERSION_CHAIN.getByName(
    'avc_' + path + '/1',
  );
  const newerHistory = env.PINNED_NEWER_AGGREGATE_VERSION_CHAIN.getByName(
    'avc_' + path + '/2',
  );
  const destination = env.PINNED_SERVICE_CHAIN.getByName(
    'sc_' + systemId + '/reservations',
  );
  const readChain = async (aggregateIndex: number) =>
    Effect.runPromise(
      readRpcEnvelope(await chain.getAggregateCommand({ aggregateIndex })),
    );
  const readDestination = async (serviceIndex: number) =>
    Effect.runPromise(
      readRpcEnvelope(await destination.getServiceCommand({ serviceIndex })),
    );
  return {
    olderSystem,
    pinnedSystem,
    chain,
    older,
    newer,
    olderHistory,
    newerHistory,
    readChain,
    readDestination,
    key,
  };
}

async function readHistory(
  history: ReturnType<
    typeof env.PINNED_OLDER_AGGREGATE_VERSION_CHAIN.getByName
  >,
  aggregateIndex: number,
) {
  return Effect.runPromise(
    readRpcEnvelope(await history.getEvaluatedCommand({ aggregateIndex })),
  );
}

async function readRows(
  repo:
    | ReturnType<typeof env.PINNED_OLDER_REPO.getByName>
    | ReturnType<typeof env.PINNED_AGGREGATE_CHAIN.getByName>,
  tableName: string,
) {
  const rows = Schema.Struct({
    _tag: Schema.Literal('Success'),
    success: Schema.Struct({
      rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  });
  return Schema.decodeUnknownSync(Schema.Struct({ result: rows }))(
    await repo.getRepoTableRows({ tableName }),
  ).result.success.rows;
}

async function providerCalls() {
  return (await env.PINNED_PROVIDER.list({ prefix: 'provider/' })).objects.map(
    object => object.key,
  );
}

testPinnedOwners(
  'replays one payment across pinned owners without repeating the provider or reservation',
  async () => {
    const owners = await pinnedCheckout();
    const { chain, older, newer } = owners;
    const { systemId, aggregateName } = owners.key;
    const decode = Schema.decodeUnknownSync(OwnerReleaseIdentitySchema);
    const first = decode(
      await env.PINNED_OLDER_OWNER.getOwnerReleaseIdentity(),
    );
    const second = decode(
      await env.PINNED_NEWER_OWNER.getOwnerReleaseIdentity(),
    );
    expect(first).toMatchObject({
      systemId,
      release: { aggregateName, aggregateVersion: 1 },
    });
    expect(second).toMatchObject({
      systemId,
      release: { aggregateName, aggregateVersion: 2 },
    });
    expect(first.versionId).not.toBe(second.versionId);
    expect(
      owners.pinnedSystem.aggregates.checkout.releases[1].external,
    ).toEqual({});

    const paymentId = 'pay_pinned';
    const parent = await chain.admitDirectCommand({
      command: {
        ...checkout,
        kind: 'actor',
        actorName: 'system',
        actorVersion: 2,
        origin: 'system',
        commandName: 'requestPayment',
        contractVersion: 1,
        payload: JSON.stringify({ paymentId }),
      },
    });
    expect(parent.result).toMatchObject({ success: { aggregateIndex: 1 } });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    await expect
      .poll(() => owners.readChain(2), recovery)
      .toMatchObject({
        kind: 'continuation',
        origin: 'external',
        branch: 'onSuccess',
        commandName: 'recordPayment',
        contractVersion: 2,
        aggregateVersion: 2,
        outcome: success,
      });
    const child = await owners.readChain(2);
    assert(child?.payload);
    expect(JSON.parse(child.payload)).toEqual({
      paymentId,
      providerDecision: 'declined',
    });
    await expect
      .poll(() => owners.readDestination(1), recovery)
      .toMatchObject({ commandName: 'createReservation', outcome: success });
    const reservation = await owners.readDestination(1);
    await expect
      .poll(() => readHistory(owners.olderHistory, 2), recovery)
      .toMatchObject({ id: child.id, outcome: success });
    for (const [repo, decision] of [
      [older, 'adapted-declined'],
      [newer, 'declined'],
    ] as const) {
      expect(
        await readRows(repo, getTableName(payment.drizzleSchema)),
      ).toMatchObject([{ id: paymentId, decision }]);
      expect(await readRows(repo, 'materializationHead')).toMatchObject([
        { aggregateIndex: 2 },
      ]);
    }
    expect(await providerCalls()).toHaveLength(1);
    expect(await owners.readDestination(1)).toEqual(reservation);
    expect(await owners.readDestination(2)).toBeNull();
  },
  30_000,
);

testPinnedOwners.each([
  {
    paymentId: 'pay_mapper_failure',
    commandName: 'recordPayment',
    contractVersion: 2,
  },
  {
    paymentId: 'pay_review_mapper_failure',
    commandName: 'reviewPayment',
    contractVersion: 1,
  },
])(
  'publishes $commandName mapper failure on both pinned owners',
  async ({ paymentId, commandName, contractVersion }) => {
    const owners = await pinnedCheckout();
    const { chain, older, newer } = owners;
    const admission = await chain.admitDirectCommand({
      command: {
        ...checkout,
        kind: 'actor',
        actorName: 'system',
        actorVersion: 2,
        origin: 'system',
        commandName: 'requestPayment',
        contractVersion: 1,
        payload: JSON.stringify({ paymentId }),
      },
    });
    expect(admission.result).toMatchObject({ success: { aggregateIndex: 1 } });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    const parent = await Effect.runPromise(
      readRpcEnvelope(await newer.readEvaluatedCommand({ aggregateIndex: 1 })),
    );
    const request = parent.operations[0];
    assert(request?.operationName === 'external');
    const expected = {
      externalOrigin: {
        parentCommandId: parent.id,
        operationIndex: request.operationIndex,
      },
      commandName,
      contractVersion,
      aggregateVersion: 2,
      payload: null,
    };
    await expect
      .poll(() => owners.readChain(2), recovery)
      .toMatchObject({
        ...expected,
        outcome: {
          _tag: 'Failure',
          failure: { code: 'external-continuation-payload-failed' },
        },
      });
    const child = await owners.readChain(2);
    assert(child?.outcome);
    expect((await older.catchupCommands(2)).result._tag).toBe('Success');
    expect(
      (await older.readEvaluatedCommand({ aggregateIndex: 2 })).result._tag,
    ).toBe('Success');
    for (const history of [owners.olderHistory, owners.newerHistory]) {
      await expect
        .poll(() => readHistory(history, 2), recovery)
        .toMatchObject({
          ...expected,
          id: child.id,
          outcome: child.outcome,
          operations: [],
        });
    }
    expect(await providerCalls()).toHaveLength(1);
    expect(await owners.readDestination(1)).toBeNull();
  },
  30_000,
);

testPinnedOwners(
  'retains the review checkpoint during an adapter outage and rejects forged replay before resuming checkout',
  async () => {
    const owners = await pinnedCheckout();
    const { chain, older, newer } = owners;
    const address = {
      ...checkout,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 2,
      origin: 'system',
    } as const;
    const request = await chain.admitDirectCommand({
      command: {
        ...address,
        commandName: 'requestPayment',
        contractVersion: 1,
        payload: '{"paymentId":"pay_review"}',
      },
    });
    expect(request.result).toMatchObject({ success: { aggregateIndex: 1 } });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    const parent = await Effect.runPromise(
      readRpcEnvelope(await newer.readEvaluatedCommand({ aggregateIndex: 1 })),
    );
    const operation = parent.operations[0];
    assert(operation?.operationName === 'external');
    await expect
      .poll(() => owners.readChain(2), recovery)
      .toMatchObject({
        ...checkout,
        kind: 'continuation',
        origin: 'external',
        branch: 'onFailure',
        externalOrigin: {
          parentCommandId: parent.id,
          operationIndex: operation.operationIndex,
        },
        commandName: 'reviewPayment',
        contractVersion: 1,
      });
    expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
    expect(
      (await newer.readEvaluatedCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({ success: { outcome: success } });
    await expect
      .poll(() => readHistory(owners.olderHistory, 2), recovery)
      .toMatchObject({
        commandName: 'reviewPayment',
        outcome: {
          _tag: 'Failure',
          failure: { code: 'aggregate-contract-unsupported' },
        },
      });
    await expect
      .poll(() => readRows(chain, 'externalOperationOutbox'), recovery)
      .toEqual([]);
    const before = await readRows(older, 'materializationHead');
    expect(before).toMatchObject([{ aggregateIndex: 2 }]);
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    const admission = await chain.admitDirectCommand({
      command: {
        ...address,
        commandName: 'finishCheckout',
        contractVersion: 2,
        payload: '{"reason":"completed"}',
      },
    });
    expect(admission.result).toMatchObject({ success: { aggregateIndex: 3 } });
    expect((await chain.executeCommandsThrough(3)).result._tag).toBe('Success');
    const pulled = await older.catchupCommands(3);
    expect(pulled.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-replay-adapter-failed' },
    });
    expect(await readRows(older, 'materializationHead')).toEqual(before);
    const spans = pulled.telemetry.spans.map(span => span.name);
    expect(spans).toContain('FanoutQueue.getPage');
    expect(spans).not.toContain('AggregateChain.readAggregateCommand');
    using replay = await older.replayCommandsFanoutSubscriber(owners.key);
    const finalized = await owners.readChain(3);
    assert(finalized?.outcome);
    const pushed = await replay.receive({
      rows: [{ ...finalized, payload: '{"reason":"changed"}' }],
      lastIndex: 3,
    });
    expect(pushed.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-command-identity-mismatch' },
    });
    expect(pushed.telemetry.spans.map(span => span.name)).toContain(
      'AggregateChain.readAggregateCommand',
    );
    expect(await readRows(older, 'materializationHead')).toEqual(before);
    await env.PINNED_PROVIDER.delete('replay-source-unavailable');
    const finish = { commandName: 'finishCheckout', outcome: success };
    expect((await older.catchupCommands(3)).result._tag).toBe('Success');
    expect(
      (await older.readEvaluatedCommand({ aggregateIndex: 3 })).result,
    ).toMatchObject({ success: finish });
    for (const [repo, history] of [
      [older, owners.olderHistory],
      [newer, owners.newerHistory],
    ] as const) {
      expect(await readRows(repo, 'materializationHead')).toMatchObject([
        { aggregateIndex: 3 },
      ]);
      await expect
        .poll(() => readHistory(history, 3), recovery)
        .toMatchObject(finish);
    }

    expect(await providerCalls()).toHaveLength(1);
    expect(await owners.readDestination(1)).toBeNull();
  },
  30_000,
);

testPinnedOwners(
  'replays an Agent command on a pinned owner with no Agent declaration',
  async () => {
    const owners = await pinnedCheckout();
    const { chain, key } = owners;
    const original = owners.olderSystem.aggregates.checkout;
    expect(Object.keys(original.releases)).toEqual(['1']);
    expect(
      original.releases[1].contracts.reviewScheduledPayment.next,
    ).toBeUndefined();
    expect(original).not.toHaveProperty('agents');
    const agentName = 'payment-reviewer';
    const agentVersion = 1;
    expect(
      (await chain.activateAgentVersion({ agentName, agentVersion })).result
        ._tag,
    ).toBe('Success');
    const command = {
      kind: 'agent',
      agentName,
      agentVersion,
      ...checkout,
      commandName: 'reviewScheduledPayment',
      contractVersion: 2,
      payload: '{"resourceId":"pay_review","dueAt":120}',
    } as const;
    const admitted = await chain.admitFromAggregateAgentNode({
      source: { ...key, agentName },
      pushIndex: 1,
      command,
    });
    expect(admitted.result._tag).toBe('Success');
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    for (const history of [owners.newerHistory, owners.olderHistory]) {
      await expect
        .poll(() => readHistory(history, 1), recovery)
        .toMatchObject({
          ...command,
          id: expect.stringMatching(/^cmd_checkout_[0-9a-f]{8}-[0-9a-f]{4}-7/),
          pushIndex: 1,
          outcome: success,
        });
    }
    expect(await owners.readChain(2)).toBeNull();
    expect(await providerCalls()).toEqual([]);
    expect(await owners.readDestination(1)).toBeNull();
  },
  30_000,
);

testGameReplay(
  'replays saved Game positions through the newer writer without changing history or producing more external work',
  async () => {
    const original = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/player.replay/game/2`,
    );
    const parallel = env.GAME_REPLAY_WRITER.getByName(
      `avr_${getInstanceSystemId()}/player.replay/game/3`,
    );
    expect((await original.awaitStartup()).result._tag).toBe('Success');
    expect((await parallel.awaitStartup()).result._tag).toBe('Success');
    const newCommandIds = vi.spyOn(shapeIds, 'makeIdFromAbbreviation');
    const chooser = vi.fn(() => Effect.succeed(4));
    const release = system.aggregates.game.releases[2];
    const gameRows = shapeIds.makeDrizzleSchemaFromTable(
      release.models.game.table,
    );
    const positions = shapeIds.makeDrizzleSchemaFromTable(
      release.models.savedPosition.table,
    );
    const source = await runInDurableObject(original, instance =>
      config.managedRuntime.runPromise(
        Effect.gen(function* () {
          const { db, schema, key } = instance;
          const { commitWithRecovery } = instance.repoAlarms;
          const originalInput = {
            commitWithRecovery,
            aggregateRelease: release,
            key,
            mode: 'original',
          } as const;
          const create = {
            id: 'cmd_game_create',
            aggregateName: 'game',
            aggregateVersion: 2,
            aggregateId: key.aggregateId,
            aggregateIndex: 1,
            kind: 'actor',
            origin: 'session',
            actorName: 'human',
            actorAccess: { _tag: 'Authorized', access: {} },
            actorVersion: 2,
            claims: {
              aggregateId: key.aggregateId,
              identity: { userId: 'player' },
              identityBindings: {},
              projection: {},
              claims: { instanceId: 'gam_replay' },
            },
            nodeId: 'node_game_replay',
            sessionName: 'game',
            sessionId: 'sesn_game_replay',
            sessionIndex: 1,
            pushIndex: 1,
            commandName: 'createGame',
            contractVersion: 1,
            payload: JSON.stringify({ id: 'gam_replay' }),
            outcome: null,
          } as const satisfies IAdmittedAggregateCommand;
          const created = yield* materializeCommandTx(db, {
            ...originalInput,
            row: create,
          });
          assert(created, 'Game creation skipped');

          const x: IAdmittedAggregateCommand = {
            ...create,
            id: 'cmd_game_retained_x',
            aggregateIndex: 2,
            sessionIndex: 2,
            pushIndex: 2,
            commandName: 'playX',
            payload: JSON.stringify({
              id: 'gam_replay',
              board: '.........',
              square: 0,
            }),
          };
          const modelOperation = yield* encodeOperation({
            commandId: x.id,
            operationIndex: 0,
            operation: {
              operationName: 'update',
              model: release.models.game,
              modelVersion: 1,
              resourceId: 'gam_replay',
              body: { attributes: { board: 'X........' } },
            },
          });
          const frozen = yield* playExternalOMoveDefinitionV1.externalOperation
            .make({ payload: { id: 'gam_replay', board: 'X........' } })
            .pipe(
              Effect.flatMap(operation =>
                prepareAggregateExternalOperation({
                  aggregateRelease: release,
                  operationIndex: 1,
                  operation,
                }),
              ),
            );
          const outcome = replayOutcome;
          const retained: IEvaluatedAggregateCommand = {
            ...x,
            outcome,
            operations: [
              Struct.omit(modelOperation, ['commandId']),
              {
                operationName: 'external',
                ...frozen,
              },
            ],
            dispositionChainHash: advanceDispositionChainHash({
              previousDispositionChainHash: created.dispositionChainHash,
              aggregateIndex: x.aggregateIndex,
              commandId: x.id,
              outcome,
            }),
          };
          newCommandIds.mockClear();
          const replay = {
            ...originalInput,
            row: { ...x, outcome },
            mode: 'replay',
          } as const;
          const beforeReplay = () => ({
            ...readMaterialization(instance),
            game: db.select().from(gameRows).all(),
          });
          const before = beforeReplay();
          for (const changed of [
            { id: 'cmd_other' as const },
            { aggregateIndex: 3 },
            { dispositionChainHash: '0'.repeat(64) },
          ]) {
            const error = yield* Effect.exit(
              materializeCommandTx(db, {
                ...replay,
                retainedCommand: { ...retained, ...changed },
              }),
            );
            expect(Exit.findError(error)).toMatchObject({
              success: { code: 'aggregate-replay-history-mismatch' },
            });
            expect(beforeReplay()).toEqual(before);
          }
          const restored = yield* materializeCommandTx(db, {
            ...replay,
            retainedCommand: retained,
          });
          expect(restored).toEqual(retained);
          expect(newCommandIds).not.toHaveBeenCalled();

          const save = {
            ...x,
            id: 'cmd_game_old_save',
            aggregateIndex: 3,
            sessionIndex: 3,
            pushIndex: 3,
            commandName: 'savePosition',
            payload: JSON.stringify({
              gameId: 'gam_replay',
              positionId: 'pos_retained',
            }),
          } as const;
          const saved = yield* materializeCommandTx(db, {
            ...originalInput,
            row: save,
          });
          assert(saved, 'Saved position skipped');
          expect(saved.outcome._tag).toBe('Success');
          expect(saved.operations).toMatchObject([
            {
              operationName: 'create',
              modelName: 'savedPosition',
              modelVersion: 1,
              resourceId: 'pos_retained',
            },
          ]);

          const continuation = yield* buildExternalContinuation(release, {
            ...frozen,
            externalOutcome: {
              _tag: 'Success',
              success: 4,
              recordedAt: new Date(1_000),
            },
          });
          const { payload, failure, ...contract } = continuation;
          if (payload === null) throw failure;
          const observed = yield* materializeCommandTx(db, {
            ...originalInput,
            row: {
              ...contract,
              payload,
              id: 'cmd_game_observed',
              externalOrigin: {
                parentCommandId: x.id,
                operationIndex: frozen.operationIndex,
              },
              aggregateName: 'game',
              aggregateId: key.aggregateId,
              aggregateVersion: 2,
              aggregateIndex: 4,
              kind: 'continuation',
              origin: 'external',
              branch: 'onSuccess',
              outcome: null,
            },
          });
          const moved = yield* materializeCommandTx(db, {
            ...originalInput,
            row: {
              ...x,
              id: 'cmd_game_original_x',
              aggregateIndex: 5,
              sessionIndex: 4,
              pushIndex: 4,
              payload: JSON.stringify({
                id: 'gam_replay',
                board: 'X...O....',
                square: 1,
              }),
            },
          });
          assert(restored && observed && moved, 'Game execution skipped');
          expect(observed.outcome._tag).toBe('Success');
          expect(moved.operations).toMatchObject([
            { operationName: 'update', operationIndex: 0 },
            {
              operationName: 'external',
              operationIndex: 1,
              externalContractName: 'playExternalOMove',
              externalContractVersion: 1,
              payload: { id: 'gam_replay', board: 'XX..O....' },
            },
          ]);
          expect(newCommandIds).not.toHaveBeenCalled();
          const commands = [created, restored, saved, observed, moved];
          const publication = yield* Effect.forEach(
            db.select().from(schema.aggregateVersionChainOutbox).all(),
            row =>
              aggregateVersionRepoDbConfig.tables.aggregateVersionChainOutbox
                .decodeRow(row)
                .pipe(Effect.flatMap(decodeAggregateEvaluatedCommandRow)),
          );
          expect(publication).toEqual(commands);
          return {
            save,
            commands,
            resources: db.select().from(gameRows).all(),
            positions: db.select().from(positions).all(),
            head: db.select().from(schema.materializationHead).all(),
          };
        }).pipe(Effect.provideService(ChooseComputerMove, chooser)),
      ),
    );
    expect(source.resources).toMatchObject([
      { id: 'gam_replay', board: 'XX..O....', computerMoveFailure: null },
    ]);
    expect(source.positions).toMatchObject([
      {
        id: 'pos_retained',
        gameId: 'gam_replay',
        content: JSON.stringify({ board: 'X........' }),
      },
    ]);
    expect(source.head).toEqual([
      {
        singletonId: 1,
        aggregateIndex: 5,
        dispositionChainHash: source.commands[4]?.dispositionChainHash,
      },
    ]);
    newCommandIds.mockClear();
    const replayed = await parallel.replaySavedPosition({
      commands: source.commands,
      save: {
        ...source.save,
        id: 'cmd_game_new_save',
        aggregateVersion: 3,
        actorVersion: 3,
        aggregateIndex: 6,
        sessionIndex: 5,
        pushIndex: 5,
        contractVersion: 2,
        payload: JSON.stringify({
          gameId: 'gam_replay',
          positionId: 'pos_reverse',
        }),
      },
    });
    expect(replayed.commands).toHaveLength(source.commands.length);
    expect(replayed.duplicates).toEqual([]);
    expect(replayed.resources).toEqual(source.resources);
    expect(replayed.head).toEqual(source.head);
    expect(replayed.publication).toEqual(replayed.commands);
    expect(
      replayed.commands.flatMap(command =>
        command.operations.map(operation => operation.operationName),
      ),
    ).toEqual(['create', 'update', 'create', 'update', 'update']);
    expect(replayed.commands[2]?.operations).toMatchObject([
      {
        operationName: 'create',
        modelName: 'savedPosition',
        modelVersion: 2,
        resourceId: 'pos_retained',
      },
    ]);
    assert(replayed.retained);
    expect(replayed.retained.id).toBe('pos_retained');
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(SavedPositionContentV2))(
        replayed.retained.content,
      ),
    ).toEqual({ board: 'X........', turn: 'O' });
    const newSavedCommand = replayed.updated;
    assert(newSavedCommand);
    expect(newSavedCommand.outcome._tag).toBe('Success');
    expect(replayed.positions).toMatchObject([
      {
        id: 'pos_retained',
        content: JSON.stringify({ board: 'X........', turn: 'O' }),
      },
      {
        id: 'pos_reverse',
        content: JSON.stringify({ board: 'XX..O....', turn: 'O' }),
      },
    ]);
    await runInDurableObject(original, instance =>
      config.managedRuntime.runPromise(
        Effect.gen(function* () {
          const { db, key } = instance;
          const { commitWithRecovery } = instance.repoAlarms;
          const {
            operations: _operations,
            dispositionChainHash: _hash,
            ...row
          } = newSavedCommand;
          const replay = {
            row,
            commitWithRecovery,
            key,
            aggregateRelease: release,
            mode: 'replay',
            retainedCommand: null,
          } as const;
          const reversed = yield* materializeCommandTx(db, replay);
          assert(reversed, 'Reverse save replay skipped');
          expect(reversed.outcome._tag).toBe('Success');
          expect(reversed.operations).toMatchObject([
            {
              operationName: 'create',
              modelName: 'savedPosition',
              modelVersion: 1,
              resourceId: 'pos_reverse',
            },
          ]);
          expect(yield* materializeCommandTx(db, replay)).toBeUndefined();
          const savedPositions = db.select().from(positions).all();
          expect(savedPositions).toHaveLength(2);
          expect(
            savedPositions.find(position => position.id === 'pos_retained'),
          ).toEqual(source.positions[0]);
          expect(
            savedPositions.find(position => position.id === 'pos_reverse'),
          ).toMatchObject({
            content: JSON.stringify({ board: 'XX..O....' }),
          });
        }).pipe(Effect.provideService(System, system)),
      ),
    );
    expect(newCommandIds).not.toHaveBeenCalled();
    expect(chooser).not.toHaveBeenCalled();
  },
);

testFinishedGame(
  'saves finished Games with no next turn and refuses unavailable or differently claimed Games',
  async () => {
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/player.finished/game/3`,
    );
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        Effect.gen(function* () {
          const { db, key } = instance;
          const { commitWithRecovery } = instance.repoAlarms;
          const release = system.aggregates.game.releases[3];
          const originalInput = {
            commitWithRecovery,
            aggregateRelease: release,
            key,
            mode: 'original',
          } as const;
          const gameRows = shapeIds.makeDrizzleSchemaFromTable(
            release.models.game.table,
          );
          const positions = shapeIds.makeDrizzleSchemaFromTable(
            release.models.savedPosition.table,
          );
          let aggregateIndex = 1;
          let pushIndex = 1;
          const create = {
            id: 'cmd_finished_create',
            aggregateName: 'game',
            aggregateVersion: 3,
            aggregateId: key.aggregateId,
            aggregateIndex,
            kind: 'actor',
            origin: 'session',
            actorName: 'human',
            actorAccess: { _tag: 'Authorized', access: {} },
            actorVersion: 3,
            claims: {
              aggregateId: key.aggregateId,
              identity: { userId: 'player' },
              identityBindings: {},
              projection: {},
              claims: { instanceId: 'gam_finished' },
            },
            nodeId: 'node_finished',
            sessionName: 'game',
            sessionId: 'sesn_finished',
            sessionIndex: pushIndex,
            pushIndex,
            commandName: 'createGame',
            contractVersion: 1,
            payload: JSON.stringify({ id: 'gam_finished' }),
            outcome: null,
          } as const satisfies IAdmittedAggregateCommand;
          const created = yield* materializeCommandTx(db, {
            ...originalInput,
            row: create,
          });
          expect(created?.outcome._tag).toBe('Success');
          for (const { square, computerSquare } of [
            { square: 0, computerSquare: 3 },
            { square: 1, computerSquare: 4 },
            { square: 2, computerSquare: null },
          ]) {
            const current = db.select().from(gameRows).get();
            assert(current, 'Command-created Game is missing');
            const moved = yield* materializeCommandTx(db, {
              ...originalInput,
              row: {
                ...create,
                id: `cmd_finished_x_${square}`,
                aggregateIndex: ++aggregateIndex,
                pushIndex: ++pushIndex,
                sessionIndex: pushIndex,
                commandName: 'playX',
                payload: JSON.stringify({
                  id: 'gam_finished',
                  board: current.board,
                  square,
                }),
              },
            });
            assert(moved, 'Game move skipped');
            expect(moved.outcome._tag).toBe('Success');
            const external = moved.operations.find(
              operation => operation.operationName === 'external',
            );
            if (computerSquare === null) {
              expect(external).toBeUndefined();
              continue;
            }
            assert(external, 'Expected recorded O move');
            const continuation = yield* buildExternalContinuation(release, {
              ...external,
              externalOutcome: {
                _tag: 'Success',
                success: computerSquare,
                recordedAt: new Date(1_000),
              },
            });
            const { payload, failure, ...contract } = continuation;
            if (payload === null) throw failure;
            const observed = yield* materializeCommandTx(db, {
              ...originalInput,
              row: {
                ...contract,
                payload,
                id: `cmd_game_observed_${aggregateIndex}`,
                externalOrigin: {
                  parentCommandId: moved.id,
                  operationIndex: external.operationIndex,
                },
                aggregateName: 'game',
                aggregateVersion: 3,
                aggregateId: key.aggregateId,
                aggregateIndex: ++aggregateIndex,
                kind: 'continuation',
                origin: 'external',
                branch: 'onSuccess',
                outcome: null,
              },
            });
            expect(observed?.outcome._tag).toBe('Success');
          }
          expect(db.select().from(gameRows).get()).toMatchObject({
            board: 'XXXOO....',
          });
          const saved = yield* materializeCommandTx(db, {
            ...originalInput,
            row: {
              ...create,
              id: 'cmd_finished_save',
              aggregateIndex: ++aggregateIndex,
              pushIndex: ++pushIndex,
              sessionIndex: pushIndex,
              commandName: 'savePosition',
              contractVersion: 2,
              payload: JSON.stringify({
                gameId: 'gam_finished',
                positionId: 'pos_finished',
              }),
            },
          });
          expect(saved?.outcome._tag).toBe('Success');
          const finished = db.select().from(positions).get();
          assert(finished, 'Finished saved position is missing');
          expect(
            yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(SavedPositionContentV2),
            )(finished.content),
          ).toEqual({ board: 'XXXOO....', turn: null });
          const beforeRefusals = db.select().from(positions).all();
          for (const [gameId, instanceId, positionId, code] of [
            ['gam_missing', 'gam_missing', 'pos_missing', 'game-unavailable'],
            [
              'gam_finished',
              'gam_other',
              'pos_wrong_claim',
              'aggregate-guard-failed',
            ],
          ] as const) {
            const refused = yield* materializeCommandTx(db, {
              ...originalInput,
              row: {
                ...create,
                id: `cmd_refuse_${positionId}`,
                aggregateIndex: ++aggregateIndex,
                pushIndex: ++pushIndex,
                sessionIndex: pushIndex,
                commandName: 'savePosition',
                contractVersion: 2,
                claims: {
                  ...create.claims,
                  claims: { ...create.claims.claims, instanceId },
                },
                payload: JSON.stringify({ gameId, positionId }),
              },
            });
            expect(refused?.outcome).toMatchObject({
              _tag: 'Failure',
              failure: { code },
            });
            expect(refused?.operations).toEqual([]);
            expect(db.select().from(positions).all()).toEqual(beforeRefusals);
          }
        }),
      ),
    );
  },
);

const replayOutcome = {
  finalizedAt: new Date(1_000),
  _tag: 'Success',
  success: null,
} as const;
const replayInput = {
  id: 'cmd_replay',
  aggregateId: 'acc_replay',
  aggregateName: 'account',
  aggregateVersion: 1,
  aggregateIndex: 1,
  commandName: 'missingHere',
  contractVersion: 1,
  payload: '{}',
  outcome: replayOutcome,
} as const;
const viewer = {
  kind: 'actor',
  origin: 'session',
  actorName: 'viewer',
  actorVersion: 1,
  claims: {
    aggregateId: 'acc_replay',
    identity: { userId: 'one' },
    claims: {},
    identityBindings: {},
    projection: {},
  },
  nodeId: 'node_replay',
  sessionName: 'viewer',
  sessionId: 'sesn_replay',
  sessionIndex: 1,
  pushIndex: 1,
} as const;

const accountKey = {
  systemId: getInstanceSystemId(),
  aggregateId: 'acc_replay',
  aggregateName: 'account',
};
const accountKeyV2 = { ...accountKey, aggregateVersion: 2 };
function accountRepo(aggregateVersion: number) {
  const name = Effect.runSync(
    aggregateVersionRepoNameUtils.makeName({ ...accountKey, aggregateVersion }),
  );
  return env.AGGREGATE_VERSION_REPO.getByName(name);
}

async function openAccountRepo(aggregateVersion: number) {
  const repo = accountRepo(aggregateVersion);
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  return repo;
}

const booker = { ...viewer, actorName: 'booker', sessionName: 'booker' };
const bookerKey = {
  ...accountKeyV2,
  actorName: booker.actorName,
  actorVersion: booker.actorVersion,
  projection: {},
};

async function openAggregateReservations() {
  await Effect.runPromise(
    readRpcEnvelope(await env.SYSTEM_REPO.getByName('system').initialize()),
  );
  return {
    source: Effect.runSync(AggregateChain.getRepo({ key: accountKey })),
    repo: accountRepo(2),
  };
}

async function observeBooker(nodeId: string, aggregateVersion = 2) {
  const key = { ...bookerKey, aggregateVersion };
  const chain = Effect.runSync(AggregateChain.getRepo({ key: accountKey }));
  const registration = await chain.registerNode({
    nodeId,
    aggregateVersion,
    actorName: booker.actorName,
    actorVersion: booker.actorVersion,
    sessionName: booker.sessionName,
    claims: booker.claims,
    create: true,
  });
  expect(registration.result).toEqual({ _tag: 'Success', success: true });
  const { claimsSchema, contracts, exposedModels } = bookerV1;
  const lock = makeAggregateSessionLock({
    identity: makeIdentity({ userId: primitives.text() }),
    ...key,
    sessionName: booker.sessionName,
    claimsSchema,
    models: exposedModels,
    modelNames: ['reservation'],
    contracts,
  });
  return observeSessionCommands(
    await Effect.runPromise(
      forwardSessionSocket({
        request: new Request('https://actor/ws-aggregate-session-commands', {
          headers: { Upgrade: 'websocket' },
        }),
        systemId: key.systemId,
        admission: {
          kind: 'aggregateActor',
          aggregateName: key.aggregateName,
          aggregateId: key.aggregateId,
          aggregateVersion,
          nodeId: null,
          claims: booker.claims,
          aggregateSessionLock: lock,
        },
      }),
    ),
    {
      nodeId,
      aggregateIndex: 0,
      dispositionChainHash: genesisDispositionChainHash(),
    },
  );
}
const { origin: _origin, ...bookerInput } = booker;
const reserveInput = {
  ...bookerInput,
  aggregateName: accountKey.aggregateName,
  aggregateId: accountKey.aggregateId,
  aggregateVersion: 2,
  commandName: 'reserve',
  contractVersion: 1,
};
const firstSlot = JSON.stringify({ reservationId: 'rsv_a', expiresAt: 7 });
const sameSlot = JSON.stringify({ reservationId: 'rsv_b', expiresAt: 7 });

testAccountV2.each([
  ['missing authorization decision', {}],
  ['contradictory agent provenance', { agentName: 'scheduler' }],
  ['command ID', { id: 'cmd_other' }],
  ['position', { aggregateIndex: 2 }],
  ['name', { aggregateName: 'another' }],
  ['aggregate ID', { aggregateId: 'acc_other' }],
  ['release', { aggregateVersion: 1 }],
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
  'rejects a conflicting original Aggregate %s after compaction',
  async (field, change) => {
    const { source, repo } = await openAggregateReservations();
    using session = await observeBooker(booker.nodeId);
    const admission = await source.admitFromAggregateNode({
      commands: [{ ...reserveInput, payload: firstSlot }],
    });
    expect(admission.result._tag).toBe('Success');
    const position = { aggregateIndex: 1 };
    const original = await Effect.runPromise(
      readRpcEnvelope(await source.executeCommand(position)),
    );
    await expect
      .poll(
        async () =>
          (await readRows(source, 'commandProgress'))[0]?.compactedThroughIndex,
        { timeout: 4_000 },
      )
      .toBeGreaterThanOrEqual(position.aggregateIndex);
    const get = AggregateVersionChain.prototype.getEvaluatedCommand;
    const read = vi
      .spyOn(AggregateVersionChain.prototype, 'getEvaluatedCommand')
      .mockImplementation(async function (this: AggregateVersionChain, props) {
        if (this.key.aggregateVersion !== 2) return get.call(this, props);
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
          field === 'contradictory agent provenance'
            ? 'aggregate-evaluated-command-invalid'
            : 'aggregate-command-identity-mismatch',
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
testAccountV2(
  'finalizes one Aggregate slot conflict and resolves only the losing Session with its failure',
  async () => {
    const { source, repo } = await openAggregateReservations();
    using first = await observeBooker(booker.nodeId);
    using second = await observeBooker('node_peer');
    // Hold dispatch so the Chain's outbox proves exactly which work survived.
    vi.spyOn(
      AggregateVersionRepo.prototype,
      'enqueueInvocation',
    ).mockResolvedValue(
      await Effect.runPromise(
        makeWorkerRpcEnvelope(
          Effect.fail(makeZerospinError('external-invocation-invalid')),
        ),
      ),
    );
    // 1 — Neither producer sees the other's result before submitting.
    const firstRequest = { ...reserveInput, payload: firstSlot };
    const secondRequest = {
      ...reserveInput,
      nodeId: 'node_peer',
      payload: sameSlot,
    };
    const admissions = await Promise.all([
      source.admitFromAggregateNode({ commands: [firstRequest] }),
      source.admitFromAggregateNode({ commands: [secondRequest] }),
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
    const winner = await Effect.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand({ aggregateIndex: 1 })),
    );
    const loser = await Effect.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand({ aggregateIndex: 2 })),
    );
    expect(winner.outcome._tag).toBe('Success');
    assert(
      winner.kind === 'actor' &&
        winner.origin === 'session' &&
        loser.kind === 'actor' &&
        loser.origin === 'session',
    );
    const loserSlot =
      loser.nodeId === booker.nodeId ? 'slt_rsv_a' : 'slt_rsv_b';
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
    const older = await Effect.runPromise(
      getAggregateVersionRepo({ key: { ...accountKey, aggregateVersion: 1 } }),
    );
    expect((await older.catchupCommands(2)).result._tag).toBe('Success');
    expect(
      (await older.readEvaluatedCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      success: { id: loser.id, outcome: success },
    });
    await expect
      .poll(() => readRows(source, 'commandProgress'))
      .toMatchObject([{ compactedThroughIndex: 2 }]);
    expect((await source.executeCommand({ aggregateIndex: 2 })).result).toEqual(
      {
        _tag: 'Success',
        success: loser,
      },
    );
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      success: { id: loser.id, outcome: loser.outcome },
    });
    expect(
      (await source.readReplayPage({ afterIndex: 1, maxIndex: 2 })).result,
    ).toMatchObject({
      success: { rows: [{ id: loser.id, outcome: loser.outcome }] },
    });
    const malformed = { aggregateIndex: 2, unexpected: true };
    expect((await repo.readEvaluatedCommand(malformed)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-execution-index-invalid' },
    });
    const startup = vi.spyOn(AggregateVersionRepo.prototype, 'onRepoStartup');
    const read = vi.spyOn(
      AggregateVersionRepo.prototype,
      'readEvaluatedCommand',
    );
    expect((await source.executeCommand({ aggregateIndex: 2 })).result).toEqual(
      {
        _tag: 'Success',
        success: loser,
      },
    );
    expect(read).toHaveBeenCalledExactlyOnceWith({
      aggregateIndex: 2,
      command: expect.objectContaining({ id: loser.id, aggregateVersion: 2 }),
    });
    expect(startup).not.toHaveBeenCalled();
    startup.mockRestore();
    read.mockRestore();
    expect(await readRows(source, 'externalOperationOutbox')).toMatchObject([
      { parentCommandId: winner.id },
    ]);
    const firstWon = winner.nodeId === booker.nodeId;
    const [winningSession, losingSession] = firstWon
      ? [first, second]
      : [second, first];
    const winnerId = firstWon ? 'rsv_a' : 'rsv_b';

    expect(await readRows(repo, 'reservation')).toMatchObject([
      { id: winnerId },
    ]);
    expect(await readRows(repo, 'materializationHead')).toMatchObject([
      { aggregateIndex: 2, dispositionChainHash: loser.dispositionChainHash },
    ]);
    expect(await readRows(repo, 'reservationSlot')).toMatchObject([
      { id: `slt_${winnerId}` },
    ]);

    // 3 — A later command advances both Sessions past the private refusal.
    const next = await source.admitFromAggregateNode({
      commands: [
        {
          ...reserveInput,
          sessionIndex: 2,
          pushIndex: 2,
          payload: JSON.stringify({ reservationId: 'rsv_next', expiresAt: 8 }),
        },
      ],
    });
    expect(next.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(3)).result._tag).toBe(
      'Success',
    );
    expect(
      (await repo.readEvaluatedCommand({ aggregateIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { _tag: 'Success' } },
    });
    for (const session of [first, second]) {
      await expect.poll(() => session.commands.length).toBe(3);
    }
    expect(
      losingSession.commands.filter(row => row.id === loser.id),
    ).toMatchObject([
      {
        pushIndex: 1,
        failure: conflict,
        delta: { upserted: [], deleted: [] },
      },
    ]);
    expect(winningSession.commands[1]).toMatchObject({
      id: loser.id,
      failure: null,
    });
    expect(winningSession.commands[1]).not.toHaveProperty('pushIndex');
  },
  20_000,
);

/*
 * 1. Commit both commands on V1.
 * 2. Replay them under stricter V2 constraints.
 * 3. Check the original outcome and private resolutions.
 */
testAccountV2(
  'keeps the V1 Aggregate success private when V2 rejects its replay',
  async () => {
    const { source, repo } = await openAggregateReservations();
    using origin = await observeBooker(booker.nodeId, 1);
    using receiving = await observeBooker('node_receiving');
    // 1 — V1 allows both reservations.
    const command = { ...reserveInput, aggregateVersion: 1 };
    const admissions = await source.admitFromAggregateNode({
      commands: [
        { ...command, payload: firstSlot },
        { ...command, sessionIndex: 2, pushIndex: 2, payload: sameSlot },
      ],
    });
    expect(admissions.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    const position = { aggregateIndex: 2 };
    const original = await Effect.runPromise(
      readRpcEnvelope(await source.getAggregateCommand(position)),
    );
    expect(original?.outcome?._tag).toBe('Success');

    // 2 — V2 applies its own unique key when catching up.
    expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
    const evaluated = await Effect.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand(position)),
    );
    expect(evaluated).toMatchObject({
      id: original?.id,
      operations: [],
      outcome: {
        finalizedAt: original?.outcome?.finalizedAt,
        _tag: 'Failure',
        failure: { code: 'operation-unique-conflict' },
      },
    });
    expect(await readRows(repo, 'reservation')).toMatchObject([
      { id: 'rsv_a' },
    ]);
    expect(await readRows(repo, 'materializationHead')).toMatchObject([
      {
        aggregateIndex: 2,
        dispositionChainHash: evaluated.dispositionChainHash,
      },
    ]);

    // 3 — Only V1 returns the two original resolutions.
    expect((await source.getAggregateCommand(position)).result).toEqual({
      _tag: 'Success',
      success: original,
    });
    await expect.poll(() => receiving.commands.length).toBe(2);
    await expect.poll(() => origin.commands.length).toBe(2);
    expect(origin.commands).toMatchObject([
      { pushIndex: 1, failure: null },
      { id: original?.id, pushIndex: 2, failure: null },
    ]);
    expect(receiving.commands.map(row => [row.pushIndex, row.failure])).toEqual(
      [
        [undefined, null],
        [undefined, null],
      ],
    );
  },
  20_000,
);

testAccountV2(
  'leaves the admitted Aggregate command pending when the publication insert fails',
  async () => {
    const { source, repo } = await openAggregateReservations();
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(repo, ({ db }) => {
      db.run(sql`CREATE TRIGGER reject_publication BEFORE INSERT ON aggregateVersionChainOutbox
      BEGIN SELECT RAISE(ABORT, 'UNIQUE constraint failed: aggregateVersionChainOutbox.aggregateIndex'); END`);
    });
    const reply = await source.admitFromAggregateNode({
      commands: [{ ...reserveInput, payload: firstSlot }],
    });
    expect(reply.result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-original-execution-defect' },
    });
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: null, nodeId: booker.nodeId },
    });
    expect(await readRows(repo, 'materializationHead')).toEqual([]);
    expect(await readRows(repo, 'reservation')).toEqual([]);
    expect(await readRows(repo, 'aggregateVersionChainOutbox')).toEqual([]);
    expect(await readRows(source, 'externalOperationOutbox')).toEqual([]);
  },
);

testAccountV2(
  'stops restoration on a conflicting create without replacing retained output',
  async () => {
    const repo = await openAccountRepo(2);
    await runInDurableObject(repo, async instance => {
      const { db, key, repoAlarms } = instance;
      const replay = {
        key,
        commitWithRecovery: repoAlarms.commitWithRecovery,
        aggregateRelease: accountV2,
        mode: 'replay',
      } as const;
      const firstRow = {
        ...replayInput,
        ...booker,
        commandName: 'reserve',
        payload: JSON.stringify({ reservationId: 'rsv_a', expiresAt: 7 }),
      };
      const first = await config.managedRuntime.runPromise(
        materializeCommandTx(db, {
          ...replay,
          row: firstRow,
          retainedCommand: null,
        }),
      );
      assert(first);
      const row = {
        ...firstRow,
        id: 'cmd_restore' as const,
        aggregateIndex: 2,
        sessionIndex: 2,
        pushIndex: 2,
      };
      const retainedCommand = {
        ...row,
        operations: first.operations,
        dispositionChainHash: advanceDispositionChainHash({
          previousDispositionChainHash: first.dispositionChainHash,
          aggregateIndex: row.aggregateIndex,
          commandId: row.id,
          outcome: row.outcome,
        }),
      };
      const before = readMaterialization(instance);
      const reservations = accountV2.models.reservation.drizzleSchema;
      const resources = db.select().from(reservations).all();
      const exit = await config.managedRuntime.runPromise(
        materializeCommandTx(db, { ...replay, row, retainedCommand }).pipe(
          Effect.exit,
        ),
      );
      assert(Exit.isFailure(exit));
      expect(exit.cause.reasons).toMatchObject([
        { _tag: 'Fail', error: { code: 'operation-unique-conflict' } },
      ]);
      expect(readMaterialization(instance)).toEqual(before);
      expect(db.select().from(reservations).all()).toEqual(resources);
    });
  },
);

const localSystem = makeSystem({
  name: 'replay-resolution',
  aggregates: {
    account: { releases: { 1: replaySource, 2: aggregateRelease } },
  },
});

function readMaterialization({ db, schema }: AggregateVersionRepo) {
  return {
    head: db.select().from(schema.materializationHead).all(),
    outbox: db.select().from(schema.aggregateVersionChainOutbox).all(),
  };
}

testAccountV2.each([
  {
    name: 'missing local contract',
    source: {
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
    },
  },
  {
    name: 'removed Actor contract',
    source: { ...viewer, commandName: 'afterRefusal' },
  },
  {
    name: 'unsupported lineage',
    source: {
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'lineage',
      contractVersion: 2,
    },
  },
] as const)(
  'retains a replay refusal for $name and advances',
  async ({ source }) => {
    const repo = await openAccountRepo(2);
    await runInDurableObject(repo, async instance => {
      const {
        db,
        key,
        repoAlarms: { commitWithRecovery },
      } = instance;
      const replay = {
        key,
        commitWithRecovery,
        aggregateRelease,
        mode: 'replay',
        retainedCommand: null,
      } as const;
      const row = { ...replayInput, ...source };
      const refused = await config.managedRuntime.runPromise(
        materializeCommandTx(db, { ...replay, row }).pipe(
          Effect.provideService(System, localSystem),
        ),
      );
      expect(replayProgram).not.toHaveBeenCalled();
      assert(refused);
      expect(refused.operations).toEqual([]);
      expect(refused.outcome).toMatchObject({
        finalizedAt: row.outcome.finalizedAt,
        _tag: 'Failure',
        failure: { code: 'aggregate-contract-unsupported' },
      });
      expect(readMaterialization(instance)).toMatchObject({
        head: [
          {
            aggregateIndex: 1,
            dispositionChainHash: refused.dispositionChainHash,
          },
        ],
        outbox: [{ id: row.id }],
      });
      const next = await config.managedRuntime.runPromise(
        materializeCommandTx(db, {
          ...replay,
          row: {
            ...replayInput,
            kind: 'actor',
            actorName: 'system',
            actorVersion: 1,
            origin: 'system',
            id: 'cmd_next',
            aggregateIndex: 2,
            commandName: 'afterRefusal',
          },
        }).pipe(Effect.provideService(System, localSystem)),
      );
      expect(next?.outcome._tag).toBe('Success');
      expect(replayProgram).toHaveBeenCalledOnce();
      expect(readMaterialization(instance).head).toMatchObject([
        { aggregateIndex: 2 },
      ]);
    });
  },
);

const systemInput = {
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
} as const;
testAccountV2.each([
  [
    'source contract',
    { ...systemInput, commandName: 'unknown' },
    'actor-contract-lineage-unsupported',
  ],
  [
    'payload',
    { ...systemInput, payload: '{"unexpected":' },
    'decode-command-payload-failed',
  ],
  ['unexposed contract', viewer, 'actor-contract-lineage-unsupported'],
  [
    'malformed claims',
    { ...viewer, claims: { ...viewer.claims, identity: { userId: 42 } } },
    'command-claims-unsupported',
  ],
  [
    'foreign claims',
    { ...viewer, claims: { ...viewer.claims, aggregateId: 'acc_other' } },
    'aggregate-command-scope-mismatch',
  ],
  [
    'actor version',
    { ...viewer, actorVersion: 99 },
    'actor-version-unsupported',
  ],
  [
    'actor name',
    { ...viewer, actorName: 'absent' },
    'actor-version-unsupported',
  ],
] as const)(
  'stops replay before publication on invalid %s',
  async (_, change, code) => {
    const repo = await openAccountRepo(2);
    await runInDurableObject(repo, async instance => {
      const row = { ...replayInput, ...change };
      const before = readMaterialization(instance);
      const exit = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: instance.key,
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row,
          aggregateRelease,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, localSystem), Effect.exit),
      );
      assert(Exit.isFailure(exit));
      expect(exit.cause.reasons).toMatchObject([
        { _tag: 'Fail', error: { code } },
      ]);
      expect(replayProgram).not.toHaveBeenCalled();
      expect(readMaterialization(instance)).toEqual(before);
    });
  },
);

testAccountV1(
  'holds Aggregate release work from an undelivered assignment through the continuation outcome and its follow-on assignment',
  async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');

    const aggregateId = 'acc_follow_on';
    const repoName = `ac_${getInstanceSystemId()}/${aggregateId}/account`;
    const chain = env.AGGREGATE_CHAIN.getByName(repoName);
    const retire = async () =>
      Effect.runPromise(readRpcEnvelope(await catalog.retireRelease(release)));
    const blocked = { status: 'blocked', release };
    const owner = {
      status: 'active',
      repoType: 'AggregateChain',
      repoName,
      release,
      durableObjectId: chain.id.toString(),
    };
    const initialEnqueue = Promise.withResolvers<void>();
    const followOnEnqueue = Promise.withResolvers<void>();
    const enqueue = AggregateVersionRepo.prototype.enqueueInvocation;
    using enqueues = vi
      .spyOn(AggregateVersionRepo.prototype, 'enqueueInvocation')
      .mockImplementation(
        async function (this: AggregateVersionRepo, assignment) {
          await (
            assignment.enqueueIndex === 1 ? initialEnqueue : followOnEnqueue
          ).promise;
          return enqueue.call(this, assignment);
        },
      );
    const evaluateChild = Promise.withResolvers<void>();
    const finalize = aggregateFinalization.finalizeCommandRows;
    using _finalization = vi
      .spyOn(aggregateFinalization, 'finalizeCommandRows')
      .mockImplementation(props =>
        props.rows[0]?.commandName === 'retryAggregateProbe'
          ? Effect.promise(() => evaluateChild.promise).pipe(
              Effect.andThen(finalize(props)),
            )
          : finalize(props),
      );

    try {
      const admitted = await chain.admitDirectCommand({
        command: {
          kind: 'actor',
          actorName: 'system',
          actorVersion: 1,
          origin: 'system',
          ...release,
          aggregateId,
          commandName: 'requestProbe',
          contractVersion: 1,
          payload: JSON.stringify({ reservationId: 'rsv_unavailable' }),
        },
      });
      expect(admitted.result).toMatchObject({ success: { aggregateIndex: 1 } });

      await expect.poll(() => enqueues.mock.calls.length, recovery).toBe(1);
      const first = enqueues.mock.calls[0]![0];
      const decision = await retire();
      expect(decision).toEqual({
        ...blocked,
        blockers: [
          {
            ...owner,
            registrationId: expect.any(String),
            work: [
              {
                step: 'assignment-awaiting-enqueue-acknowledgement',
                aggregateIndex: 1,
                enqueueIndex: 1,
                ...operationPosition(first),
              },
            ],
          },
        ],
      });
      const firstBlocker =
        decision.status === 'blocked' && decision.blockers[0];
      if (!firstBlocker || !('registrationId' in firstBlocker)) {
        expect.fail('Expected the AggregateChain registration');
      }
      const registration = {
        ...owner,
        registrationId: firstBlocker.registrationId,
      };
      initialEnqueue.resolve();
      await expect.poll(retire, recovery).toEqual({
        ...blocked,
        blockers: [
          {
            ...registration,
            work: [
              {
                step: 'command-awaiting-outcome',
                aggregateIndex: 2,
                commandId: expect.stringMatching(/^cmd_account_/),
              },
            ],
          },
        ],
      });
      evaluateChild.resolve();
      await expect.poll(() => enqueues.mock.calls.length, recovery).toBe(2);
      const next = enqueues.mock.calls[1]![0];
      expect(operationPosition(next)).not.toEqual(operationPosition(first));
      expect(await retire()).toEqual({
        ...blocked,
        blockers: [
          {
            ...registration,
            work: [
              {
                step: 'assignment-awaiting-enqueue-acknowledgement',
                aggregateIndex: 2,
                enqueueIndex: 2,
                ...operationPosition(next),
              },
            ],
          },
        ],
      });
      followOnEnqueue.resolve();
      await expect
        .poll(
          async () =>
            (await chain.getAggregateCommand({ aggregateIndex: 3 })).result,
          recovery,
        )
        .toMatchObject({
          success: {
            externalOrigin: operationPosition(next),
            commandName: 'recordAggregateProbe',
            outcome: { _tag: 'Success' },
          },
        });
      await expect
        .poll(retire, recovery)
        .toEqual({ status: 'retired', release });
    } finally {
      initialEnqueue.resolve();
      evaluateChild.resolve();
      followOnEnqueue.resolve();
    }
  },
);

testAccountV1.each([
  [
    'contract version',
    2,
    { reservationId: 'rsv_wrong_version' },
    /^external-operation-definition-unavailable$/u,
  ],
  ['missing payload key', 1, {}, /Missing key\s+at \["reservationId"\]/u],
] as const)(
  'retains an unavailable pinned Aggregate invocation for retry: %s',
  async (_, externalContractVersion, payload, expectedFailure) => {
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_invalid/account/1`,
    );
    await runInDurableObject(repo, async (instance, state) => {
      const pending: Promise<unknown>[] = [];
      const waitUntil = state.waitUntil;
      state.waitUntil = promise => {
        pending.push(promise);
        waitUntil.call(state, promise);
      };
      try {
        const parentCommandId = 'cmd_invalid';
        const enqueueIndex = 1;
        const assignment = {
          enqueueIndex,
          parentCommandId,
          operationIndex: 0,
          externalContractVersion,
          payload,
          externalContractName: 'probeAggregateReservationWork',
          parentAggregateIndex: 1,
        } as const;
        expect((await instance.enqueueInvocation(assignment)).result).toEqual({
          _tag: 'Success',
          success: { acknowledgedEnqueueIndex: enqueueIndex },
        });
        await instance.onAlarm();
        const work = await Promise.allSettled(pending);
        expect(work).toContainEqual(
          expect.objectContaining({
            status: 'rejected',
            reason: expect.objectContaining({
              message: expect.stringMatching(expectedFailure),
            }),
          }),
        );
        const row = instance.db
          .select()
          .from(instance.schema.externalInvocations)
          .get();
        assert(row);
        expect(row).toMatchObject({
          parentCommandId,
          operationIndex: 0,
          status: 'running',
          externalOutcome: null,
          submission: null,
        });
        expect(JSON.parse(row.assignment)).toEqual(assignment);
        expect(await state.storage.getAlarm()).not.toBeNull();
        expect(await readAggregateExternalAttempts()).toEqual([]);
      } finally {
        state.waitUntil = waitUntil;
      }
    });
  },
);

testAccountV1.each(['accept', 'refuse'] as const)(
  'records the ordinary continuation guard and program outcome: %s',
  async admission => {
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_external/account/1`,
    );
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    const executions: string[] = [];
    const contract = makeContract({
      definition: defineAggregateContract('continueWithoutActor'),
      version: 1,
      payload: {},
      failures: {
        refused: ContractError.schema({ code: 'external-refused' }),
      },
      guard: input =>
        Effect.gen(function* () {
          expect(input).not.toHaveProperty('claims');
          expect(input).not.toHaveProperty('kind');
          executions.push('guard');
          if (admission === 'refuse') {
            return yield* input.failures.refused.make({
              message: 'External guard refused',
            });
          }
        }),
      program: input =>
        Effect.sync(() => {
          expect(input).not.toHaveProperty('claims');
          expect(input).not.toHaveProperty('kind');
          executions.push('program');
        }),
    });
    const aggregateRelease = makeAggregate({
      definition: { name: 'account' },
      version: 1,
      models: {},
      actors: {},

      contracts: { continueWithoutActor: contract },
    });
    const localSystem = makeSystem({
      name: 'claims-free-external-commands',
      aggregates: {
        account: { releases: { 1: aggregateRelease } },
      },
    });
    const command = {
      ...replayInput,
      commandName: 'continueWithoutActor',
      aggregateId: 'acc_external',
      kind: 'continuation',
      origin: 'external',
      branch: 'onSuccess',
      externalOrigin: { parentCommandId: 'cmd_parent', operationIndex: 0 },
      outcome: null,
    } as const;
    const result = await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: command,
          aggregateRelease,
          key: instance.key,
          mode: 'original',
        }).pipe(Effect.provideService(System, localSystem)),
      ),
    );
    if (admission === 'refuse') {
      expect(result?.outcome).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'external-refused' },
      });
      expect(executions).toEqual(['guard']);
    } else {
      expect(result?.outcome).toMatchObject({
        _tag: 'Success',
        success: null,
      });
      expect(executions).toEqual(['guard', 'program']);
    }
    expect(result).toMatchObject({
      ...command,
      outcome: expect.anything(),
      operations: [],
    });
    expect(result).not.toHaveProperty('claims');
  },
);

testAccountV2.each(['guard', 'program'] as const)(
  'retains an evaluated Aggregate %s refusal and advances replay',
  async phase => {
    const repo = await openAccountRepo(2);
    const command = {
      ...replayInput,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'refuseReplay',
      payload: JSON.stringify({ phase }),
    } as const;
    const result = await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: command,
          aggregateRelease,
          key: instance.key,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, localSystem)),
      ),
    );
    expect(result?.outcome).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'replay-refused',
        message:
          phase === 'guard' ? 'Guard refused replay' : 'Program refused replay',
      },
    });
    expect(result?.operations).toEqual([]);
    const state = await runInDurableObject(repo, readMaterialization);
    expect(state.head).toMatchObject([{ aggregateIndex: 1 }]);
    expect(state.outbox.map(row => JSON.parse(row.outcome))).toEqual([
      JSON.parse(JSON.stringify(result?.outcome)),
    ]);
  },
);

for (const [name, adapter, code] of [
  ['missing', {}, 'contract-payload-adapter-missing'],
  [
    'failed',
    {
      down: () =>
        Effect.fail(makeZerospinError('contract-down-adapter-refused')),
    },
    'contract-payload-adapter-failed',
  ],
  [
    'invalid',
    { down: () => Effect.succeed({ value: 1.5 }) },
    'contract-payload-adapter-output-invalid',
  ],
  [
    'async',
    { down: () => Effect.promise(() => Promise.resolve({ value: 0 })) },
    null,
  ],
  [
    'refused',
    {
      down: () => Effect.succeed<typeof DownAdapterRefused>(DownAdapterRefused),
    },
    'contract-down-adapter-refused',
  ],
] as const) {
  testAccountV1.each([
    { mode: 'original', aggregateVersion: 1, outcome: null },
    { mode: 'replay', aggregateVersion: 2, outcome: replayOutcome },
  ] as const)(
    `handles ${name} Aggregate payload adaptation during $mode execution`,
    async ({ mode, aggregateVersion, outcome }) => {
      const repo = env.AGGREGATE_VERSION_REPO.getByName(
        `avr_${getInstanceSystemId()}/acc_adapter/account/1`,
      );
      expect((await repo.awaitStartup()).result._tag).toBe('Success');
      // refuseReplay has no down adapter. Other cases inject the fault in the V2 declaration.
      if ('down' in adapter) {
        vi.spyOn(payloadAdapter, 'down').mockImplementation(adapter.down);
      }
      const row = {
        ...replayInput,
        aggregateId: 'acc_adapter',
        commandName: name === 'missing' ? 'refuseReplay' : 'adaptPayload',
        contractVersion: 2,
        payload: name === 'missing' ? '{"phase":"program"}' : '{"value":0}',
        kind: 'actor',
        actorName: 'system',
        actorVersion: mode === 'original' ? 1 : 3,
        origin: 'system',
        aggregateVersion,
        outcome,
      } as const;
      await runInDurableObject(repo, async instance => {
        const {
          db,
          key,
          repoAlarms: { commitWithRecovery },
        } = instance;
        const input = {
          key,
          commitWithRecovery,
          aggregateRelease: replaySource,
        };
        const execution =
          mode === 'original' ? { mode } : { mode, retainedCommand: null };
        const exit = await config.managedRuntime.runPromise(
          materializeCommandTx(db, { ...input, row, ...execution }).pipe(
            Effect.provideService(System, localSystem),
            Effect.exit,
          ),
        );
        expect(replayProgram).not.toHaveBeenCalled();
        if (name === 'refused' && mode === 'replay') {
          assert(Exit.isSuccess(exit) && exit.value);
          expect(exit.value.outcome).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'aggregate-contract-unsupported' },
          });
          expect(exit.value.operations).toEqual([]);
          const next = await config.managedRuntime.runPromise(
            materializeCommandTx(db, {
              ...input,
              mode,
              retainedCommand: null,
              row: {
                ...row,
                id: 'cmd_after_refusal',
                commandName: 'afterRefusal',
                payload: '{}',
                contractVersion: 1,
                aggregateIndex: 2,
              },
            }).pipe(Effect.provideService(System, localSystem)),
          );
          expect(next?.outcome._tag).toBe('Success');
          expect(replayProgram).toHaveBeenCalledOnce();
          expect(readMaterialization(instance).head).toMatchObject([
            { aggregateIndex: 2 },
          ]);
          return;
        }
        assert(Exit.isFailure(exit));
        if (code === null) {
          expect(
            exit.cause.reasons.some(
              reason =>
                Cause.isDieReason(reason) &&
                Cause.isAsyncFiberError(reason.defect),
            ),
          ).toBe(true);
        } else {
          expect(exit.cause.reasons).toMatchObject([
            { _tag: 'Fail', error: { code } },
          ]);
        }
        expect(readMaterialization(instance)).toEqual({ head: [], outbox: [] });
      });
    },
  );
}

describeOutbox?.('Aggregate external operation outbox', () => {
  let source: ReturnType<typeof env.AGGREGATE_CHAIN.getByName>;
  const destination = { ...release, aggregateId: 'acc_external' };
  beforeEach(async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_external/account`,
    );
    expect((await source.executeCommandsThrough(0)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(source);
    await runInDurableObject(source, (_, { storage }) => storage.deleteAlarm());
  });

  it.each([
    {
      name: 'keeps independent invocation cursors across success and refusal',
      secondReservation: 'rsv_refused',
      secondResult: {
        _tag: 'Failure',
        failure: { code: 'aggregate-probe-refused' },
      },
    },
    {
      name: 'supplies each owning Aggregate ID for identical external operation payloads',
      secondReservation: 'rsv_probe',
      secondResult: { _tag: 'Success' },
    },
  ])('$name', async ({ secondReservation, secondResult }) => {
    for (const [aggregateId, reservationId, childResult] of [
      ['acc_first', 'rsv_probe', { _tag: 'Success' }],
      ['acc_second', secondReservation, secondResult],
    ] as const) {
      const key = {
        systemId: getInstanceSystemId(),
        aggregateName: 'account',
        aggregateId,
        aggregateVersion: 1,
      };
      const chain = env.AGGREGATE_CHAIN.getByName(
        `ac_${key.systemId}/${aggregateId}/account`,
      );
      const repo = await Effect.runPromise(getAggregateVersionRepo({ key }));
      const call = await chain.executeDirectCommand({
        command: {
          kind: 'actor',
          actorName: 'system',
          actorVersion: 1,
          origin: 'system',
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId,
          commandName: 'requestProbe',
          contractVersion: 1,
          payload: JSON.stringify({ reservationId }),
        },
      });
      const parent = (await repo.readEvaluatedCommand({ aggregateIndex: 1 }))
        .result;
      assert(parent._tag === 'Success');
      const operation = parent.success.operations[0];
      assert(operation?.operationName === 'external');
      expect(operation.payload).toEqual({ reservationId });
      const position = {
        parentCommandId: parent.success.id,
        operationIndex: operation.operationIndex,
      };
      expect(parent.success.outcome._tag).toBe('Success');
      expect(call.result).toEqual({
        _tag: 'Success',
        success: parent.success.outcome,
      });
      const reply = (await chain.getAggregateCommand({ aggregateIndex: 2 }))
        .result;
      assert(reply._tag === 'Success' && reply.success);
      expect(reply.success).toMatchObject({
        externalOrigin: position,
        aggregateId,
        aggregateVersion: 1,
        commandName: 'recordAggregateProbe',
        payload: JSON.stringify({
          reservationId,
          observation: 'completed',
        }),
        outcome: childResult,
      });
      await expect
        .poll(async () => (await repo.inspectInvocation(position)).result)
        .toMatchObject({
          success: { acknowledgedEnqueueIndex: 1, invocation: null },
        });
    }
    const attempts = await readAggregateExternalAttempts();
    expect(attempts).toHaveLength(2);
    expect(attempts).toEqual(
      expect.arrayContaining([
        { aggregateId: 'acc_first', payload: { reservationId: 'rsv_probe' } },
        {
          aggregateId: 'acc_second',
          payload: { reservationId: secondReservation },
        },
      ]),
    );
  });

  it('retains and resends the Aggregate submission when its acknowledgement names the parent index', async () => {
    const repo = await Effect.runPromise(
      getAggregateVersionRepo({
        key: { ...destination, systemId: getInstanceSystemId() },
      }),
    );
    const admit = AggregateChain.prototype.admitExternalContinuation;
    const admittedIndexes: number[] = [];
    const releaseRetry = Promise.withResolvers<void>();
    using admissions = vi
      .spyOn(AggregateChain.prototype, 'admitExternalContinuation')
      .mockImplementation(async function (this: AggregateChain, submission) {
        const reply = await admit.call(this, submission);
        if (reply.result._tag === 'Failure') return reply;
        admittedIndexes.push(reply.result.success.aggregateIndex);
        if (admittedIndexes.length === 1) {
          return {
            ...reply,
            result: {
              ...reply.result,
              success: { aggregateIndex: submission.parentAggregateIndex },
            },
          };
        }
        await releaseRetry.promise;
        return reply;
      });

    let position: typeof ExternalOperationPositionSchema.Type;
    try {
      expect(
        (
          await source.admitDirectCommand({
            command: {
              kind: 'actor',
              actorName: 'system',
              actorVersion: 1,
              origin: 'system',
              ...destination,
              commandName: 'requestProbe',
              contractVersion: 1,
              payload: JSON.stringify({ reservationId: 'rsv_probe' }),
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { aggregateIndex: 1 } });
      await expect.poll(() => admittedIndexes, recovery).toEqual([2, 2]);
      const submission = admissions.mock.calls[0]![0];
      position = operationPosition(submission);
      expect(submission.parentAggregateIndex).toBe(1);
      expect(admissions.mock.calls[1]).toEqual([submission]);
      const { invocation } = await Effect.runPromise(
        readRpcEnvelope(await repo.inspectInvocation(position)),
      );
      expect(invocation?.status).toBe('submitting');
      expect(invocation?.submission).toEqual(submission);
    } finally {
      releaseRetry.resolve();
    }
    await expect
      .poll(
        async () => (await repo.inspectInvocation(position)).result,
        recovery,
      )
      .toEqual({
        _tag: 'Success',
        success: { acknowledgedEnqueueIndex: 1, invocation: null },
      });
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      success: { externalOrigin: position },
    });
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 3 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
  });

  describe('mapper failure delivery', () => {
    const parent = {
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      ...release,
      aggregateId: 'acc_external',
      commandName: 'requestProbe',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_mapper_failure' }),
    } as const;

    function pauseNextSubmission() {
      const deliver = Promise.withResolvers<void>();
      const admit = AggregateChain.prototype.admitExternalContinuation;
      const admissions = vi
        .spyOn(AggregateChain.prototype, 'admitExternalContinuation')
        .mockImplementationOnce(
          async function (this: AggregateChain, submission) {
            await deliver.promise;
            return admit.call(this, submission);
          },
        );
      return { admissions, resume: deliver.resolve };
    }

    const assignmentMismatch = 'external-continuation-assignment-mismatch';
    it.each([
      ['Aggregate name', { aggregateName: 'other' }, {}, assignmentMismatch],
      ['Aggregate ID', { aggregateId: 'acc_other' }, {}, assignmentMismatch],
      ['Aggregate version', { aggregateVersion: 2 }, {}, assignmentMismatch],
      ['parent index', {}, { parentAggregateIndex: 7 }, assignmentMismatch],
      ['parent ID', {}, { parentCommandId: 'cmd_other' }, assignmentMismatch],
      [
        'operation index',
        {},
        { operationIndex: 7 },
        'external-admitted-command-unavailable',
      ],
      [
        'contract name',
        { commandName: 'requestProbe' },
        {},
        assignmentMismatch,
      ],
      ['contract version', { contractVersion: 2 }, {}, assignmentMismatch],
      ['unselected branch', { branch: 'onFailure' }, {}, assignmentMismatch],
      [
        'unexpected input',
        {},
        { unexpected: true },
        'external-continuation-invalid',
      ],
      [
        'payload and failure',
        { payload: '{}' },
        {},
        'aggregate-command-payload-failure-invalid',
      ],
      [
        'neither payload nor failure',
        {},
        { failure: null },
        'aggregate-command-payload-failure-invalid',
      ],
    ] as const)(
      'preserves the pending assignment on invalid %s',
      async (_, change, fields, code) => {
        const delivery = pauseNextSubmission();
        const waiting = source.executeDirectCommand({ command: parent });
        try {
          await expect
            .poll(() => delivery.admissions.mock.calls.length, recovery)
            .toBe(1);
          const submission = delivery.admissions.mock.calls[0]![0];
          const read = () =>
            runInDurableObject(source, ({ db, schema }) => ({
              pending: db.select().from(schema.pendingExternalOperations).all(),
              admitted: db
                .select({
                  index: schema.commandProgress.admittedThroughIndex,
                  uuid: schema.commandProgress.lastUuidV7,
                })
                .from(schema.commandProgress)
                .get(),
            }));
          const before = await read();
          expect(before).toMatchObject({
            pending: [operationPosition(submission)],
            admitted: { index: 1 },
          });
          const rejected = await source.admitExternalContinuation({
            ...submission,
            ...fields,
            command: { ...submission.command, ...change },
          });
          expect(rejected.result).toMatchObject({
            _tag: 'Failure',
            failure: { code },
          });
          expect(await read()).toEqual(before);
          expect(
            (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
          ).toEqual({ _tag: 'Success', success: null });
        } finally {
          delivery.resume();
          await waiting;
        }
      },
    );

    it('redelivers a published mapper failure at its original Aggregate index after retirement', async () => {
      const catalog = env.SYSTEM_REPO.getByName('system');
      expect(
        (await source.executeDirectCommand({ command: parent })).result,
      ).toMatchObject({ success: { _tag: 'Success' } });
      await expect
        .poll(
          () =>
            runInDurableObject(source, ({ db, schema }) => ({
              compactedThroughIndex: db
                .select()
                .from(schema.commandProgress)
                .get()?.compactedThroughIndex,
              commands: db.select().from(schema.commands).all(),
            })),
          recovery,
        )
        .toEqual({ compactedThroughIndex: 2, commands: [] });

      const child = await Effect.runPromise(
        readRpcEnvelope(
          await source.getAggregateCommand({ aggregateIndex: 2 }),
        ),
      );
      assert(
        child?.kind === 'continuation' &&
          child.origin === 'external' &&
          child.payloadFailure,
      );
      const {
        id: _id,
        externalOrigin: position,
        aggregateIndex,
        outcome,
        payloadFailure,
        ...command
      } = child;
      assert(position);
      expect(command).toMatchObject({
        commandName: 'recordAggregateProbe',
        payload: null,
      });
      expect(payloadFailure.code).toBe('external-continuation-payload-failed');
      expect(outcome).toMatchObject({
        _tag: 'Failure',
        failure: payloadFailure,
      });
      const submission = {
        ...position,
        parentAggregateIndex: 1,
        command,
        failure: payloadFailure,
      };

      await expect
        .poll(
          async () => (await catalog.retireRelease(release)).result,
          recovery,
        )
        .toEqual({
          _tag: 'Success',
          success: { status: 'retired', release },
        });
      expect(
        (await source.admitDirectCommand({ command: parent })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
      expect(
        (await source.admitExternalContinuation(submission)).result,
      ).toEqual({
        _tag: 'Success',
        success: { aggregateIndex },
      });
      for (const changed of [
        { ...submission, command: { ...command, contractVersion: 2 } },
        {
          ...submission,
          failure: { ...payloadFailure, message: 'Changed mapper failure' },
        },
      ]) {
        expect(
          (await source.admitExternalContinuation(changed)).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: {
            code: 'external-continuation-content-conflict',
            extra: {
              ...release,
              aggregateId: parent.aggregateId,
              ...position,
              aggregateIndex,
            },
          },
        });
      }
    });

    it('blocks Aggregate retirement while the executor retains a conflicting submission', async () => {
      const catalog = env.SYSTEM_REPO.getByName('system');
      const delivery = pauseNextSubmission();
      const waiting = source.executeDirectCommand({ command: parent });
      try {
        await expect
          .poll(() => delivery.admissions.mock.calls.length, recovery)
          .toBe(1);
        const submission = delivery.admissions.mock.calls[0]![0];
        assert(submission.failure);
        const competing = {
          ...submission,
          failure: { ...submission.failure, message: 'Changed mapper failure' },
        };
        // Simulate an earlier committed submission diverging from the current VersionRepo.
        const { aggregateIndex } = await runInDurableObject(
          source,
          ({ db, key }) =>
            config.managedRuntime.runPromise(
              admitExternalContinuation({
                db,
                key,
                submission: competing,
                admission: () => Effect.void,
                readSubmission: () => Effect.succeed(competing),
                commitWithRecovery: effect => effect,
                readPage: () => Effect.die('Expected pending assignment'),
              }),
            ),
        );
        expect(aggregateIndex).toBe(2);
        delivery.resume();
        const position = operationPosition(submission);
        const conflict = {
          code: 'external-continuation-content-conflict',
          extra: {
            ...release,
            aggregateId: parent.aggregateId,
            ...position,
            aggregateIndex,
          },
        };
        expect((await waiting).result).toMatchObject({
          _tag: 'Failure',
          failure: conflict,
        });
        const repo = await Effect.runPromise(
          getAggregateVersionRepo({
            key: {
              systemId: getInstanceSystemId(),
              aggregateId: parent.aggregateId,
              ...release,
            },
          }),
        );
        const retained = await Effect.runPromise(
          readRpcEnvelope(await repo.inspectInvocation(position)),
        );
        expect(retained.invocation?.submission).toEqual(submission);
        await expect
          .poll(
            async () => (await catalog.retireRelease(release)).result,
            recovery,
          )
          .toMatchObject({
            _tag: 'Success',
            success: {
              status: 'blocked',
              release,
              blockers: [
                {
                  status: 'active',
                  release,
                  repoType: 'AggregateChain',
                  durableObjectId: source.id.toString(),
                  work: [
                    {
                      step: 'conflict',
                      enqueueIndex: 1,
                      ...position,
                      conflict,
                    },
                  ],
                },
              ],
            },
          });
      } finally {
        delivery.resume();
        await waiting;
      }
    });

    it('rolls back a failed assignment deletion then deduplicates the retained child', async () => {
      const delivery = pauseNextSubmission();
      try {
        const admitted = await source.admitDirectCommand({
          command: parent,
        });
        expect(admitted.result).toMatchObject({
          success: { aggregateIndex: 1 },
        });
        await expect
          .poll(() => delivery.admissions.mock.calls.length, recovery)
          .toBe(1);
        const submission = delivery.admissions.mock.calls[0]![0];
        const { command, failure } = submission;
        assert(failure);
        const position = operationPosition(submission);
        await runInDurableObject(source, async ({ db, key, schema }) => {
          const read = () => ({
            progress: db.select().from(schema.commandProgress).get(),
            commands: db.select().from(schema.commands).all(),
            pending: db.select().from(schema.pendingExternalOperations).all(),
          });
          const before = read();
          expect(before).toMatchObject({
            progress: { admittedThroughIndex: 1 },
            pending: [position],
          });
          db.run(
            sql`CREATE TRIGGER fail_assignment_deletion BEFORE DELETE ON pendingExternalOperations BEGIN SELECT RAISE(ABORT, 'hold-assignment-deletion'); END`,
          );
          const exit = await config.managedRuntime.runPromise(
            Effect.exit(
              admitExternalContinuation({
                db,
                key,
                submission,
                admission: () => Effect.void,
                readSubmission: () => Effect.succeed(submission),
                commitWithRecovery: effect => effect,
                readPage: () =>
                  Effect.die('Expected the pending Aggregate assignment'),
              }),
            ),
          );
          assert(Exit.isFailure(exit));
          expect(exit.cause.reasons).toMatchObject([
            {
              _tag: 'Die',
              defect: {
                name: 'DrizzleQueryError',
                cause: {
                  message: expect.stringContaining('hold-assignment-deletion'),
                },
              },
            },
          ]);
          expect(read()).toEqual(before);
          db.run(sql`DROP TRIGGER fail_assignment_deletion`);
          db.run(
            sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF outcome ON commands WHEN OLD.aggregateIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`,
          );
        });
        const retried = await source.admitExternalContinuation(submission);
        expect(retried.result).toEqual({
          _tag: 'Success',
          success: { aggregateIndex: 2 },
        });
        expect(
          (await source.admitExternalContinuation(submission)).result,
        ).toEqual(retried.result);
        for (const changed of [
          { ...submission, failure: { ...failure, message: 'Different' } },
          { ...submission, command: { ...command, contractVersion: 2 } },
        ]) {
          expect(
            (await source.admitExternalContinuation(changed)).result,
          ).toMatchObject({
            _tag: 'Failure',
            failure: {
              code: 'external-continuation-content-conflict',
              extra: {
                aggregateIndex: 2,
                aggregateVersion: 1,
                ...position,
              },
            },
          });
        }
        await runInDurableObject(source, ({ db }) =>
          db.run(sql`DROP TRIGGER hold_child_outcome`),
        );
      } finally {
        delivery.resume();
      }
      await expect
        .poll(
          async () =>
            (await source.getAggregateCommand({ aggregateIndex: 2 })).result,
          recovery,
        )
        .toMatchObject({
          success: {
            outcome: {
              _tag: 'Failure',
              failure: { code: 'external-continuation-payload-failed' },
            },
          },
        });
      expect(
        (await source.getAggregateCommand({ aggregateIndex: 3 })).result,
      ).toEqual({ _tag: 'Success', success: null });
    });
  });
  it('allocates contiguous enqueue indexes for sparse Aggregate operation indexes in the outcome commit', async () => {
    await runInDurableObject(
      source,
      async ({ db, key, schema }, { storage }) => {
        // Internal admission isolates the outcome transaction from Actor authorization.
        const admitted = await config.managedRuntime.runPromise(
          makeTx('fixture.appendAggregateParent')(function* (
            tx: ITx<typeof aggregateChainDbConfig>,
          ) {
            return yield* appendAggregateCommand(tx, {
              ...viewer,
              ...destination,
              commandName: 'dispatchWork',
              contractVersion: 1,
              claims: {
                ...viewer.claims,
                aggregateId: destination.aggregateId,
              },
              payload: '{}',
            });
          })(db),
        );
        await storage.deleteAlarm();
        const operations = [2, 7].map(operationIndex => ({
          operationName: 'external' as const,
          operationIndex,
          externalContractName: 'probeAggregateReservationWork',
          externalContractVersion: 1,
          payload: { reservationId: `rsv_aggregate_${operationIndex}` },
        }));
        const outcome = replayOutcome;
        const evaluated = {
          ...admitted,
          actorAccess: { _tag: 'Authorized' as const, access: {} },
          outcome,
          operations,
          dispositionChainHash: advanceDispositionChainHash({
            previousDispositionChainHash: genesisDispositionChainHash(),
            aggregateIndex: admitted.aggregateIndex,
            commandId: admitted.id,
            outcome,
          }),
        };
        const readState = () => ({
          commands: db.select().from(schema.commands).all(),
          progress: db.select().from(schema.commandProgress).get(),
          invocations: db
            .select()
            .from(schema.externalInvocationProgress)
            .all(),
          outbox: db
            .select()
            .from(schema.externalOperationOutbox)
            .orderBy(schema.externalOperationOutbox.enqueueIndex)
            .all(),
          pending: db.select().from(schema.pendingExternalOperations).all(),
        });
        const before = readState();
        const denied = {
          _tag: 'ZerospinError',
          code: 'refused',
          message: 'refused',
          status: null,
          extra: null,
        } as const;
        const invalidOrder = 'aggregate-original-operation-index-invalid';
        const identityMismatch = 'aggregate-original-receipt-identity-mismatch';
        for (const [change, code] of [
          [{ operations: [operations[0]!, operations[0]!] }, invalidOrder],
          [{ operations: [...operations].reverse() }, invalidOrder],
          [{ id: 'cmd_other' }, identityMismatch],
          [{ aggregateIndex: 2 }, identityMismatch],
          [
            {
              outcome: {
                finalizedAt: outcome.finalizedAt,
                _tag: 'Failure',
                failure: denied,
              },
            },
            'aggregate-original-output-invalid',
          ],
        ] as const) {
          const changed = { ...evaluated, ...change };
          expect(() =>
            recordOriginalCommandOutcomeTx(db, [1], [changed], key),
          ).toThrowError(expect.objectContaining({ code }));
          expect(readState()).toEqual(before);
        }
        recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
        const committed = readState();
        recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
        for (const [changed, code] of [
          [{ ...evaluated, payload: '{"changed":true}' }, identityMismatch],
          [
            {
              ...evaluated,
              outcome: { ...outcome, finalizedAt: new Date(1001) },
            },
            'aggregate-original-output-mismatch',
          ],
        ] as const) {
          expect(() =>
            recordOriginalCommandOutcomeTx(db, [1], [changed], key),
          ).toThrowError(expect.objectContaining({ code }));
          expect(readState()).toEqual(committed);
        }
        expect(committed.outbox).toEqual(
          operations.map((operation, i) => ({
            enqueueIndex: i + 1,
            parentAggregateIndex: evaluated.aggregateIndex,
            aggregateVersion: evaluated.aggregateVersion,
            externalContractName: operation.externalContractName,
            externalContractVersion: operation.externalContractVersion,
            parentCommandId: evaluated.id,
            operationIndex: operation.operationIndex,
            payload: JSON.stringify(operation.payload),
          })),
        );
        expect(committed.invocations).toMatchObject([
          {
            aggregateVersion: 1,
            lastEnqueueIndex: 2,
            acknowledgedEnqueueIndex: 0,
          },
        ]);
      },
    );
  });
});

const teamSystem = makeSystem({
  name: 'team-replay',
  aggregates: { team: { releases: { 1: teamV1, 2: teamV2 } } },
});
const message = {
  ...replayInput,
  aggregateName: 'team',
  commandName: 'sendMessage',
  kind: 'actor',
  origin: 'direct',
  actorName: 'member',
  actorVersion: 1,
  claims: { identity: { accountId: 'alice' }, claims: { role: 'writer' } },
  actorAccess: { _tag: 'Authorized', access: {} },
  payload: JSON.stringify({ sender: 'untrusted' }),
} as const;

testAccountV2.each([
  { row: message, sender: 'alice' },
  {
    row: {
      ...replayInput,
      ...systemInput,
      aggregateName: 'team',
      commandName: 'sendMessage',
      payload: '{"sender":"welcome"}',
    },
    sender: 'welcome',
  },
])(
  'replays Team messages with the original sender $sender',
  async ({ row, sender }) => {
    await runInDurableObject(await openAccountRepo(2), async instance => {
      const evaluated = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: { ...instance.key, aggregateName: 'team' },
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row,
          aggregateRelease: teamV2,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, teamSystem)),
      );
      expect(evaluated).toMatchObject({
        ...row,
        outcome: { _tag: 'Success', success: sender },
      });
      expect(readMaterialization(instance).head).toMatchObject([
        { aggregateIndex: 1 },
      ]);
      expect(authenticate).not.toHaveBeenCalled();
      expect(authorize).not.toHaveBeenCalled();
      expect(await readAggregateExternalAttempts()).toEqual([]);
    });
  },
);

testAccountV2.each([
  {
    name: 'adapter disagreement despite an unrecorded organization',
    row: {
      ...message,
      claims: { claims: { role: 'legacy' }, identity: { accountId: 'Alice' } },
    },
    code: 'command-payload-identity-mismatch',
  },
  {
    name: 'missing originating release',
    row: { ...message, aggregateVersion: 42 },
    code: 'actor-contract-lineage-unsupported',
  },
  {
    name: 'contract version absent from the source grant',
    row: {
      ...message,
      contractVersion: 2,
      payload: '{"organizationId":"staff","senderUserId":"alice"}',
    },
    code: 'actor-contract-lineage-unsupported',
  },
])('stops Team replay on $name', async ({ row, code }) => {
  const original = structuredClone(row);
  await runInDurableObject(await openAccountRepo(2), async instance => {
    const before = readMaterialization(instance);
    const exit = await config.managedRuntime.runPromise(
      materializeCommandTx(instance.db, {
        key: { ...instance.key, aggregateName: 'team' },
        commitWithRecovery: instance.repoAlarms.commitWithRecovery,
        row,
        aggregateRelease: teamV2,
        mode: 'replay',
        retainedCommand: null,
      }).pipe(Effect.provideService(System, teamSystem), Effect.exit),
    );
    expect(exit).toMatchObject({
      _tag: 'Failure',
      cause: { reasons: [{ _tag: 'Fail', error: { code } }] },
    });
    expect(readMaterialization(instance)).toEqual(before);
    expect(row).toEqual(original);
  });
});

const latestMessage = {
  ...message,
  aggregateVersion: 2,
  actorVersion: 2,
  contractVersion: 2,
  claims: {
    identity: { userId: 'alice', organizationId: 'staff' },
    claims: { badge: 'writer' },
  },
  payload: '{"organizationId":"staff","senderUserId":"alice"}',
} as const;

testAccountV1.each([
  { badge: 'writer', result: { _tag: 'Success', success: 'alice' } },
  {
    badge: 'unknown',
    result: {
      _tag: 'Failure',
      failure: { code: 'aggregate-contract-unsupported' },
    },
  },
])(
  'adapts Team facts and payload down in the V2 source release ($badge)',
  async ({ badge, result }) => {
    const row = {
      ...latestMessage,
      claims: { ...latestMessage.claims, claims: { badge } },
    };
    const prepared = prepareAggregateReplaySource(teamV2, {
      command: row,
      receivingContractVersion: 1,
      receivingActorVersion: 1,
      finalizedAt: latestMessage.outcome.finalizedAt,
    });
    assert(Exit.isSuccess(prepared));
    const repo = await openAccountRepo(1);
    await runInDurableObject(repo, async instance => {
      const evaluated = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: { ...instance.key, aggregateName: 'team' },
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row,
          aggregateRelease: teamV1,
          mode: 'replay',
          retainedCommand: null,
          preparedReplayPayload: structuredClone(prepared.value),
        }),
      );
      expect(evaluated).toMatchObject({
        ...row,
        operations: [],
        outcome: result,
      });
    });
  },
);

testAccountV1(
  'stops Team replay when prepared facts target a different Actor version',
  async () => {
    const prepared = prepareAggregateReplaySource(teamV2, {
      command: latestMessage,
      receivingContractVersion: 1,
      receivingActorVersion: 1,
      finalizedAt: latestMessage.outcome.finalizedAt,
    });
    assert(Exit.isSuccess(prepared));
    const input = prepared.value;
    assert(input._tag === 'Prepared' && input.downFacts);
    const downFacts = { ...input.downFacts, actorVersion: 2 };
    const repo = await openAccountRepo(1);
    await runInDurableObject(repo, async instance => {
      const before = readMaterialization(instance);
      const exit = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: { ...instance.key, aggregateName: 'team' },
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: latestMessage,
          aggregateRelease: teamV1,
          mode: 'replay',
          retainedCommand: null,
          preparedReplayPayload: { ...input, downFacts },
        }).pipe(Effect.exit),
      );
      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'actor-facts-adapter-missing' } },
          ],
        },
      });
      expect(readMaterialization(instance)).toEqual(before);
    });
  },
);

testAccountV1(
  'refuses a forged Team sender before the source down adapter can discard it',
  () => {
    const prepared = prepareAggregateReplaySource(teamV2, {
      command: {
        ...latestMessage,
        payload: '{"organizationId":"staff","senderUserId":"mallory"}',
      },
      receivingContractVersion: 1,
      receivingActorVersion: 1,
      finalizedAt: latestMessage.outcome.finalizedAt,
    });
    expect(prepared).toMatchObject({
      _tag: 'Failure',
      cause: {
        reasons: [
          {
            _tag: 'Fail',
            error: { code: 'command-payload-identity-mismatch' },
          },
        ],
      },
    });
  },
);

testAccountV2.each([
  { role: 'legacy', consumer: 'protected organization binding' },
  { role: 'guest', consumer: 'guard claim' },
])(
  'advances Team replay without operations for an unrecorded $consumer',
  async ({ role }) => {
    const row = {
      ...message,
      claims: { ...message.claims, claims: { role } },
    };
    await runInDurableObject(await openAccountRepo(2), async instance => {
      const evaluated = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: { ...instance.key, aggregateName: 'team' },
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row,
          aggregateRelease: teamV2,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, teamSystem)),
      );
      expect(evaluated).toMatchObject({
        payload: row.payload,
        claims: row.claims,
        operations: [],
        outcome: {
          _tag: 'Failure',
          failure: { code: 'aggregate-contract-unsupported' },
        },
      });
      expect(readMaterialization(instance).head).toMatchObject([
        { aggregateIndex: 1 },
      ]);
    });
  },
);
