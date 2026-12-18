import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { ExternalOperationPositionSchema } from '@zerospin/core/contracts/CommandSchema';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { encodeOperation } from '@zerospin/core/contracts/encodeAppliedOperation';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { upgradeAggregateContractRelease } from '@zerospin/core/contracts/make/upgradeAggregateContractRelease';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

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
import {
  decodeAggregateEvaluatedCommandRow,
  type IEvaluatedAggregateCommand,
} from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import { prepareAggregateExternalOperation } from '../../src/externalOperations/prepareExternalOperation.ts';
import { isWorkerdProject, testIn } from '../workerdProject.ts';

import { readAggregateExternalAttempts } from './aggregateExternalProbeControls.ts';
import type { GameReplayWriter } from './gameReplayWriter.ts';
import { probeAggregateReservationWorkDefinitionV1 as aggregateExternalProbeDefinition1 } from './probeAggregateReservationWorkDefinitionV1.ts';
import config, {
  payment,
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
  await reset();
});

testPinnedOwners(
  'replays an ordinary payment continuation across independently pinned Aggregate owner Workers',
  async () => {
    const { system: pinnedSystem } = pinnedStableConfig();
    const systemId = getInstanceSystemId();
    const olderSystem = pinnedOlderConfig().system;
    const systemRepo = env.PINNED_SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system: olderSystem }),
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system: pinnedSystem }),
        })
      ).result._tag,
    ).toBe('Success');
    expect((await systemRepo.initialize()).result._tag).toBe('Success');

    const olderIdentity = Schema.decodeUnknownSync(OwnerReleaseIdentitySchema)(
      await env.PINNED_OLDER_OWNER.getOwnerReleaseIdentity(),
    );
    const newerIdentity = Schema.decodeUnknownSync(OwnerReleaseIdentitySchema)(
      await env.PINNED_NEWER_OWNER.getOwnerReleaseIdentity(),
    );
    expect(olderIdentity).toMatchObject({
      systemId,
      release: { aggregateName: 'checkout', aggregateVersion: 1 },
    });
    expect(newerIdentity).toMatchObject({
      systemId,
      release: { aggregateName: 'checkout', aggregateVersion: 2 },
    });
    expect(olderIdentity.versionId).not.toBe(newerIdentity.versionId);
    expect(pinnedSystem.aggregates.checkout.releases[1].external).toEqual({});

    const aggregateId = 'acc_pinned_payment';
    const aggregateName = 'checkout';
    const path = systemId + '/' + aggregateId + '/' + aggregateName;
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
    const paymentId = 'pay_pinned';
    const admitNewer = (
      commandName: string,
      payload: object = {},
      contractVersion = 1,
    ) =>
      chain.admitDirectSystemCommand({
        command: {
          aggregateId,
          aggregateName,
          aggregateVersion: 2,
          commandName,
          contractVersion,
          kind: 'system',
          payload: JSON.stringify(payload),
        },
      });
    const readChain = async (aggregateIndex: number) =>
      (await chain.getAggregateCommand({ aggregateIndex })).result;

    // A recovery alarm can take a full second before any pending delivery starts.
    const recoveryWindow = { timeout: 5_000 };
    const parent = (await admitNewer('requestPayment', { paymentId })).result;
    expect(parent).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 1 },
    });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    await expect
      .poll(() => readChain(2), recoveryWindow)
      .toMatchObject({
        _tag: 'Success',
        success: {
          kind: 'system',
          commandName: 'recordPayment',
          contractVersion: 2,
          aggregateVersion: 2,
          outcome: { result: { _tag: 'Success' } },
        },
      });
    const child = await readChain(2);
    if (
      child._tag !== 'Success' ||
      child.success === null ||
      child.success.payload === null
    ) {
      expect.fail(
        'Expected AggregateChain to retain the ordinary payment command',
      );
    }
    expect(JSON.parse(child.success.payload)).toEqual({
      paymentId,
      providerDecision: 'declined',
    });

    const readDestination = async (serviceIndex: number) =>
      (await destination.getServiceCommand({ serviceIndex })).result;
    await expect
      .poll(() => readDestination(1), recoveryWindow)
      .toMatchObject({
        _tag: 'Success',
        success: {
          commandName: 'createReservation',
          outcome: { result: { _tag: 'Success' } },
        },
      });
    const firstDestination = await readDestination(1);
    const providerCalls = () =>
      env.PINNED_PROVIDER.list({ prefix: 'provider/' });
    expect((await providerCalls()).objects).toHaveLength(1);

    expect(
      (await admitNewer('requestPayment', { paymentId: 'pay_review' })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 3 },
    });
    expect((await chain.executeCommandsThrough(3)).result._tag).toBe('Success');
    await expect
      .poll(() => readChain(4), recoveryWindow)
      .toMatchObject({
        _tag: 'Success',
        success: {
          kind: 'system',
          commandName: 'reviewPayment',
          contractVersion: 1,
          aggregateVersion: 2,
        },
      });
    expect(
      (await newer.awaitEvaluatedCommand({ aggregateIndex: 4 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { result: { _tag: 'Success' } } },
    });
    for (const [parentIndex, paymentId, commandName, contractVersion] of [
      [5, 'pay_mapper_failure', 'recordPayment', 2],
      [7, 'pay_review_mapper_failure', 'reviewPayment', 1],
    ] as const) {
      const aggregateIndex = parentIndex + 1;
      expect(
        (await admitNewer('requestPayment', { paymentId })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { aggregateIndex: parentIndex },
      });
      const parent = (
        await newer.awaitEvaluatedCommand({ aggregateIndex: parentIndex })
      ).result;
      if (parent._tag !== 'Success') {
        expect.fail('Payment request did not finalize');
      }
      const request = parent.success.operations[0];
      if (request?.operationName !== 'external') {
        expect.fail('Payment request did not retain an external operation');
      }

      await expect
        .poll(() => readChain(aggregateIndex), recoveryWindow)
        .toMatchObject({
          _tag: 'Success',
          success: {
            externalOrigin: {
              parentCommandId: parent.success.id,
              operationIndex: request.operationIndex,
            },
            commandName,
            contractVersion,
            aggregateVersion: 2,
            payload: null,
            outcome: {
              result: {
                _tag: 'Failure',
                failure: { code: 'external-continuation-payload-failed' },
              },
            },
          },
        });
      const failedChild = await readChain(aggregateIndex);
      if (failedChild._tag !== 'Success' || failedChild.success === null) {
        expect.fail('AggregateChain lost the failed child');
      }
      expect(
        (await older.awaitEvaluatedCommand({ aggregateIndex })).result._tag,
      ).toBe('Success');
      for (const history of [olderHistory, newerHistory]) {
        await expect
          .poll(
            async () =>
              (await history.getEvaluatedCommand({ aggregateIndex })).result,
            recoveryWindow,
          )
          .toMatchObject({
            _tag: 'Success',
            success: {
              externalOrigin: {
                parentCommandId: parent.success.id,
                operationIndex: request.operationIndex,
              },
              commandName,
              contractVersion,
              payload: null,
              outcome: failedChild.success.outcome,
              operations: [],
            },
          });
      }
    }
    const { objects: firstCalls } = await providerCalls();
    expect(firstCalls).toHaveLength(4);
    await expect
      .poll(
        async () =>
          (await olderHistory.getEvaluatedCommand({ aggregateIndex: 2 }))
            .result,
        recoveryWindow,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          id: child.success.id,
          outcome: { result: { _tag: 'Success' } },
        },
      });
    await expect
      .poll(
        async () =>
          (await olderHistory.getEvaluatedCommand({ aggregateIndex: 4 }))
            .result,
        recoveryWindow,
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          commandName: 'reviewPayment',
          outcome: {
            result: {
              _tag: 'Failure',
              failure: { code: 'aggregate-contract-unsupported' },
            },
          },
        },
      });

    const paymentTable = getTableName(payment.drizzleSchema);
    for (const [repo, decision] of [
      [older, 'adapted-declined'],
      [newer, 'declined'],
    ] as const) {
      expect(
        await repo.getRepoTableRows({ tableName: paymentTable }),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            rows: [expect.objectContaining({ id: paymentId, decision })],
          },
        },
      });
      expect(
        await repo.getRepoTableRows({ tableName: 'materializationHead' }),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: { rows: [expect.objectContaining({ aggregateIndex: 8 })] },
        },
      });
      for (const aggregateIndex of [1, 2, 3, 4]) {
        expect(
          (await repo.awaitEvaluatedCommand({ aggregateIndex })).result._tag,
        ).toBe('Success');
      }
    }
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    expect(
      (await admitNewer('finishCheckout', { reason: 'completed' }, 2)).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 9 },
    });
    const pulled = await older.awaitEvaluatedCommand({ aggregateIndex: 9 });
    expect(pulled.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-replay-adapter-failed' },
    });
    const spans = pulled.telemetry.spans.map(span => span.name);
    expect(spans).toContain('FanoutQueue.getPage');
    expect(spans).not.toContain('AggregateChain.readAggregateCommand');

    using replay = await older.replayCommandsFanoutSubscriber({
      systemId,
      aggregateId,
      aggregateName,
    });
    const finalized = await readChain(9);
    if (finalized._tag !== 'Success' || finalized.success?.outcome == null) {
      expect.fail('Expected AggregateChain to have finalized position 9');
    }
    const pushed = await replay.receive({
      rows: [{ ...finalized.success, payload: '{"reason":"changed"}' }],
      lastIndex: 9,
    });
    expect(pushed.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-command-identity-mismatch' },
    });
    expect(pushed.telemetry.spans.map(span => span.name)).toContain(
      'AggregateChain.readAggregateCommand',
    );
    expect(
      await older.getRepoTableRows({ tableName: 'materializationHead' }),
    ).toMatchObject({
      result: { _tag: 'Success', success: { rows: [{ aggregateIndex: 8 }] } },
    });
    await env.PINNED_PROVIDER.delete('replay-source-unavailable');
    expect(
      (await older.awaitEvaluatedCommand({ aggregateIndex: 9 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        commandName: 'finishCheckout',
        outcome: { result: { _tag: 'Success' } },
      },
    });
    for (const [repo, history] of [
      [older, olderHistory],
      [newer, newerHistory],
    ] as const) {
      expect(
        await repo.getRepoTableRows({ tableName: 'materializationHead' }),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: { rows: [expect.objectContaining({ aggregateIndex: 9 })] },
        },
      });
      await expect
        .poll(
          async () =>
            (await history.getEvaluatedCommand({ aggregateIndex: 9 })).result,
          recoveryWindow,
        )
        .toMatchObject({
          _tag: 'Success',
          success: {
            commandName: 'finishCheckout',
            outcome: { result: { _tag: 'Success' } },
          },
        });
    }
    expect((await providerCalls()).objects.map(object => object.key)).toEqual(
      firstCalls.map(object => object.key),
    );
    expect(await readDestination(1)).toEqual(firstDestination);
    expect(await readDestination(2)).toEqual({
      _tag: 'Success',
      success: null,
    });

    const pendingRequests = async () => {
      const reply = await chain.getRepoTableRows({
        tableName: 'externalOperationOutbox',
      });
      return Schema.decodeUnknownSync(
        Schema.Struct({
          result: Schema.Struct({
            _tag: Schema.Literal('Success'),
            success: Schema.Struct({
              rows: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
            }),
          }),
        }),
      )(reply).result.success.rows;
    };
    const nextIndex = 11;
    expect(
      (await admitNewer('requestPayment', { paymentId: 'pay_review' })).result,
    ).toMatchObject({ _tag: 'Success', success: { aggregateIndex: 10 } });
    expect((await chain.executeCommandsThrough(10)).result._tag).toBe(
      'Success',
    );
    const finalizedRequest = (
      await newer.awaitEvaluatedCommand({ aggregateIndex: 10 })
    ).result;
    if (finalizedRequest._tag !== 'Success') {
      expect.fail('The recovery request did not finalize');
    }
    const operation = finalizedRequest.success.operations[0];
    if (operation?.operationName !== 'external') {
      expect.fail('The recovery request did not retain its external operation');
    }
    await expect
      .poll(() => readChain(nextIndex), { timeout: 4_000 })
      .toMatchObject({
        _tag: 'Success',
        success: {
          externalOrigin: {
            parentCommandId: finalizedRequest.success.id,
            operationIndex: operation.operationIndex,
          },
          aggregateVersion: 2,
          commandName: 'reviewPayment',
        },
      });
    expect(
      (await newer.awaitEvaluatedCommand({ aggregateIndex: nextIndex })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { result: { _tag: 'Success' } } },
    });
    await expect.poll(pendingRequests, recoveryWindow).toEqual([]);
    const { objects: recoveryProviderCalls } = await providerCalls();
    expect(recoveryProviderCalls).toHaveLength(5);
    expect(Object.keys(olderSystem.aggregates.checkout.releases)).toEqual([
      '1',
    ]);
    expect(
      olderSystem.aggregates.checkout.releases[1].system.finishCheckout.next,
    ).toBeUndefined();
    expect(olderSystem.aggregates.checkout).not.toHaveProperty('agents');
    const agentName = 'payment-reviewer';
    const agentVersion = 1;
    expect(
      (
        await chain.activateAgentVersion({
          agentName,
          agentVersion,
        })
      ).result._tag,
    ).toBe('Success');
    const agentPayload = JSON.stringify({ reason: 'completed by Agent' });
    expect(
      (
        await chain.admitFromAggregateAgentNode({
          source: { systemId, aggregateName, aggregateId, agentName },
          pushIndex: 1,
          command: {
            commandName: 'finishCheckout',
            contractVersion: 2,
            kind: 'agent',
            agentName,
            agentVersion: 1,
            aggregateName,
            aggregateId,
            aggregateVersion: 2,
            payload: agentPayload,
          },
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      (await chain.executeCommandsThrough(nextIndex + 1)).result._tag,
    ).toBe('Success');
    for (const history of [newerHistory, olderHistory]) {
      await expect
        .poll(
          async () =>
            (
              await history.getEvaluatedCommand({
                aggregateIndex: nextIndex + 1,
              })
            ).result,
          recoveryWindow,
        )
        .toMatchObject({
          _tag: 'Success',
          success: {
            id: expect.stringMatching(
              /^cmd_checkout_[0-9a-f]{8}-[0-9a-f]{4}-7/,
            ),
            pushIndex: 1,
            commandName: 'finishCheckout',
            contractVersion: 2,
            payload: agentPayload,
            kind: 'agent',
            agentName,
            agentVersion: 1,
            aggregateVersion: 2,
            outcome: { result: { _tag: 'Success' } },
          },
        });
    }
    expect(await readChain(nextIndex + 2)).toEqual({
      _tag: 'Success',
      success: null,
    });
    expect(
      (await admitNewer('finishCheckout', { reason: 'completed' }, 2)).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: nextIndex + 2 },
    });
    expect(
      (await older.awaitEvaluatedCommand({ aggregateIndex: nextIndex + 2 }))
        .result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        commandName: 'finishCheckout',
        outcome: { result: { _tag: 'Success' } },
      },
    });
    expect((await providerCalls()).objects.map(object => object.key)).toEqual(
      recoveryProviderCalls.map(object => object.key),
    );
    expect(await readDestination(1)).toEqual(firstDestination);
    expect(await readDestination(2)).toEqual({
      _tag: 'Success',
      success: null,
    });
  },
  30_000,
);

testGameReplay(
  'replays saved Game positions through the newer writer without changing history or producing more external work',
  async () => {
    expect(
      (
        await env.SYSTEM_REPO.getByName('system').registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const original = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/player.replay/game/2`,
    );
    const parallel = env.GAME_REPLAY_WRITER.getByName(
      `avr_${getInstanceSystemId()}/player.replay/game/3`,
    );
    await runInDurableObject(original, () => undefined);
    expect((await parallel.awaitStartup()).result._tag).toBe('Success');
    const newCommandIds = vi.spyOn(shapeIds, 'makeIdFromAbbreviation');
    const chooser = vi.fn(() => Effect.succeed(4));
    const gameRows = shapeIds.makeDrizzleSchemaFromTable(
      system.aggregates.game.releases[2].models.game.table,
    );
    const source = await runInDurableObject(original, instance =>
      config.managedRuntime.runPromise(
        Effect.gen(function* () {
          const { db, schema, key } = instance;
          const { commitWithRecovery } = instance.repoAlarms;
          const release = system.aggregates.game.releases[2];
          const create: IAdmittedAggregateCommand = {
            id: 'cmd_game_create',
            aggregateName: 'game',
            aggregateVersion: 2,
            aggregateId: key.aggregateId,
            aggregateIndex: 1,
            kind: 'actor',
            actorName: 'human',
            actorVersion: 2,
            claims: {
              userId: 'player',
              aggregateId: key.aggregateId,
              instanceId: 'gam_replay',
            },
            nodeId: 'node_game_replay',
            sessionName: 'game',
            pushIndex: 1,
            commandName: 'createGame',
            contractVersion: 1,
            payload: JSON.stringify({ id: 'gam_replay' }),
            outcome: null,
          };
          const created = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row: create,
            aggregateRelease: release,
            key,
            mode: 'original',
          });
          if (created === undefined) throw new Error('Game creation skipped');

          const x: IAdmittedAggregateCommand = {
            ...create,
            id: 'cmd_game_retained_x',
            aggregateIndex: 2,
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
          const outcome: IEvaluatedAggregateCommand['outcome'] = {
            result: { _tag: 'Success', success: null },
            finalizedAt: new Date(),
          };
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
          const restored = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row: { ...x, outcome },
            aggregateRelease: release,
            key,
            mode: 'replay',
            retainedCommand: retained,
          });
          expect(restored).toEqual(retained);
          expect(newCommandIds).not.toHaveBeenCalled();

          const saved = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row: {
              ...x,
              id: 'cmd_game_old_save',
              aggregateIndex: 3,
              pushIndex: 3,
              commandName: 'savePosition',
              payload: JSON.stringify({
                gameId: 'gam_replay',
                positionId: 'pos_retained',
              }),
            },
            aggregateRelease: release,
            key,
            mode: 'original',
          });
          if (saved === undefined) throw new Error('Saved position skipped');
          expect(saved.outcome.result._tag).toBe('Success');
          expect(saved.operations).toMatchObject([
            {
              operationName: 'create',
              modelName: 'savedPosition',
              modelVersion: 1,
              resourceId: 'pos_retained',
            },
          ]);

          const continuation = yield* buildExternalContinuation(release, {
            externalContractName: frozen.externalContractName,
            externalContractVersion: frozen.externalContractVersion,
            payload: frozen.payload,
            externalOutcome: {
              _tag: 'Success',
              success: 4,
              recordedAt: new Date(),
            },
          });
          const { payload, failure, ...contract } = continuation;
          if (payload === null) throw failure;
          const observed = yield* materializeCommandTx(db, {
            commitWithRecovery,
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
              kind: 'system',
              outcome: null,
            },
            aggregateRelease: release,
            key,
            mode: 'original',
          });
          const moved = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row: {
              ...x,
              id: 'cmd_game_original_x',
              aggregateIndex: 5,
              pushIndex: 4,
              payload: JSON.stringify({
                id: 'gam_replay',
                board: 'X...O....',
                square: 1,
              }),
            },
            aggregateRelease: release,
            key,
            mode: 'original',
          });
          if (
            restored === undefined ||
            observed === undefined ||
            moved === undefined
          ) {
            throw new Error('Game execution skipped');
          }
          expect(observed.outcome.result._tag).toBe('Success');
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
            commands,
            resources: db.select().from(gameRows).all(),
            positions: db
              .select()
              .from(
                shapeIds.makeDrizzleSchemaFromTable(
                  release.models.savedPosition.table,
                ),
              )
              .all(),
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
    const newSavedCommand = await parallel.replaySavedPosition({
      commands: source.commands,
      resources: source.resources,
      head: source.head,
    });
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
          const reversed = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row,
            aggregateRelease: system.aggregates.game.releases[2],
            key,
            mode: 'replay',
            retainedCommand: null,
          });
          if (reversed === undefined) {
            throw new Error('Reverse save replay skipped');
          }
          expect(reversed.outcome.result._tag).toBe('Success');
          expect(reversed.operations).toMatchObject([
            {
              operationName: 'create',
              modelName: 'savedPosition',
              modelVersion: 1,
              resourceId: 'pos_reverse',
            },
          ]);
          expect(
            yield* materializeCommandTx(db, {
              commitWithRecovery,
              row,
              aggregateRelease: system.aggregates.game.releases[2],
              key,
              mode: 'replay',
              retainedCommand: null,
            }),
          ).toBeUndefined();
          const positions = db
            .select()
            .from(
              shapeIds.makeDrizzleSchemaFromTable(
                system.aggregates.game.releases[2].models.savedPosition.table,
              ),
            )
            .all();
          expect(positions).toHaveLength(2);
          expect(
            positions.find(position => position.id === 'pos_retained'),
          ).toEqual(source.positions[0]);
          expect(
            positions.find(position => position.id === 'pos_reverse'),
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
    expect(
      (
        await env.SYSTEM_REPO.getByName('system').registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/player.finished/game/3`,
    );
    await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        Effect.gen(function* () {
          const { db, key } = instance;
          const { commitWithRecovery } = instance.repoAlarms;
          const release = system.aggregates.game.releases[3];
          const gameRows = shapeIds.makeDrizzleSchemaFromTable(
            release.models.game.table,
          );
          const positions = shapeIds.makeDrizzleSchemaFromTable(
            release.models.savedPosition.table,
          );
          let aggregateIndex = 1;
          let pushIndex = 1;
          const create: IAdmittedAggregateCommand = {
            id: 'cmd_finished_create',
            aggregateName: 'game',
            aggregateVersion: 3,
            aggregateId: key.aggregateId,
            aggregateIndex,
            kind: 'actor',
            actorName: 'human',
            actorVersion: 3,
            claims: {
              userId: 'player',
              aggregateId: key.aggregateId,
              instanceId: 'gam_finished',
            },
            nodeId: 'node_finished',
            sessionName: 'game',
            pushIndex,
            commandName: 'createGame',
            contractVersion: 1,
            payload: JSON.stringify({ id: 'gam_finished' }),
            outcome: null,
          };
          const created = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row: create,
            aggregateRelease: release,
            key,
            mode: 'original',
          });
          expect(created?.outcome.result._tag).toBe('Success');
          for (const { square, computerSquare } of [
            { square: 0, computerSquare: 3 },
            { square: 1, computerSquare: 4 },
            { square: 2, computerSquare: null },
          ]) {
            const current = db.select().from(gameRows).get();
            if (current === undefined) {
              throw new Error('Command-created Game is missing');
            }
            const moved = yield* materializeCommandTx(db, {
              commitWithRecovery,
              row: {
                ...create,
                id: `cmd_finished_x_${square}`,
                aggregateIndex: ++aggregateIndex,
                pushIndex: ++pushIndex,
                commandName: 'playX',
                payload: JSON.stringify({
                  id: 'gam_finished',
                  board: current.board,
                  square,
                }),
              },
              aggregateRelease: release,
              key,
              mode: 'original',
            });
            if (moved === undefined) throw new Error('Game move skipped');
            expect(moved.outcome.result._tag).toBe('Success');
            const external = moved.operations.find(
              operation => operation.operationName === 'external',
            );
            if (computerSquare === null) {
              expect(external).toBeUndefined();
              continue;
            }
            if (external === undefined) {
              throw new Error('Expected recorded O move');
            }
            const continuation = yield* buildExternalContinuation(release, {
              externalContractName: external.externalContractName,
              externalContractVersion: external.externalContractVersion,
              payload: external.payload,
              externalOutcome: {
                _tag: 'Success',
                success: computerSquare,
                recordedAt: new Date(),
              },
            });
            const { payload, failure, ...contract } = continuation;
            if (payload === null) throw failure;
            const observed = yield* materializeCommandTx(db, {
              commitWithRecovery,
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
                kind: 'system',
                outcome: null,
              },
              aggregateRelease: release,
              key,
              mode: 'original',
            });
            expect(observed?.outcome.result._tag).toBe('Success');
          }
          expect(db.select().from(gameRows).get()).toMatchObject({
            board: 'XXXOO....',
          });
          const saved = yield* materializeCommandTx(db, {
            commitWithRecovery,
            row: {
              ...create,
              id: 'cmd_finished_save',
              aggregateIndex: ++aggregateIndex,
              pushIndex: ++pushIndex,
              commandName: 'savePosition',
              contractVersion: 2,
              payload: JSON.stringify({
                gameId: 'gam_finished',
                positionId: 'pos_finished',
              }),
            },
            aggregateRelease: release,
            key,
            mode: 'original',
          });
          expect(saved?.outcome.result._tag).toBe('Success');
          const finished = db.select().from(positions).get();
          if (finished === undefined) {
            throw new Error('Finished saved position is missing');
          }
          expect(
            yield* Schema.decodeUnknownEffect(
              Schema.fromJsonString(SavedPositionContentV2),
            )(finished.content),
          ).toEqual({ board: 'XXXOO....', turn: null });
          const beforeRefusals = db.select().from(positions).all();
          for (const { gameId, instanceId, positionId } of [
            {
              gameId: 'gam_missing',
              instanceId: 'gam_missing',
              positionId: 'pos_missing',
            },
            {
              gameId: 'gam_finished',
              instanceId: 'gam_other',
              positionId: 'pos_wrong_claim',
            },
          ]) {
            const refused = yield* materializeCommandTx(db, {
              commitWithRecovery,
              row: {
                ...create,
                id: `cmd_refuse_${positionId}`,
                aggregateIndex: ++aggregateIndex,
                pushIndex: ++pushIndex,
                commandName: 'savePosition',
                contractVersion: 2,
                claims: {
                  userId: 'player',
                  aggregateId: key.aggregateId,
                  instanceId,
                },
                payload: JSON.stringify({ gameId, positionId }),
              },
              aggregateRelease: release,
              key,
              mode: 'original',
            });
            expect(refused?.outcome.result).toMatchObject({
              _tag: 'Failure',
              failure: { code: 'game-unavailable' },
            });
          }
          expect(db.select().from(positions).all()).toEqual(beforeRefusals);
        }),
      ),
    );
  },
);

testAccountV2.each([
  'missing',
  'actor',
  'lineage',
  'source',
  'payload',
  'claims',
  'provenance',
] as const)(
  'retains Aggregate support refusals and preserves unresolved replay failures: %s',
  async scenario => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_replay/account/2`,
    );
    const actorCommand =
      scenario === 'actor' ||
      scenario === 'claims' ||
      scenario === 'provenance';
    const missingCommand =
      scenario === 'missing' || scenario === 'source' || scenario === 'payload';
    let programExecutions = 0;
    const ordinarySource = makeAggregateContractRelease(
      defineAggregateContract('replayCommand'),
      {
        version: scenario === 'lineage' ? 2 : 1,
        payload: {},
        program: () =>
          Effect.sync(() => {
            programExecutions += 1;
          }),
      },
    );
    const afterRefusal = makeAggregateContractRelease(
      defineAggregateContract('afterRefusal'),
      {
        version: 1,
        payload: {},
        program: () => Effect.void,
      },
    );
    const localContract = actorCommand
      ? ordinarySource
      : makeAggregateContractRelease(defineAggregateContract('replayCommand'), {
          version: 1,
          payload: {},
          program: () =>
            Effect.sync(() => {
              programExecutions += 1;
            }),
        });
    const declaredActor = system.aggregates.account.releases[1].actors.viewer;
    const actorProps = {
      db: declaredActor.db,
      authentication: declaredActor.authentication,
      exposedModels: {},
      selections: {},
    };
    const sourceActor = makeAggregateActorRelease(
      { name: 'viewer' },
      {
        ...actorProps,
        version: 1,
        contracts: { replayCommand: ordinarySource },
      },
    );
    const localActor = makeAggregateActorRelease(
      { name: 'viewer' },
      {
        ...actorProps,
        version: 2,
        contracts: {},
      },
    );
    const sourceRelease = makeAggregateRelease(
      { name: 'account' },
      {
        version: 1,
        models: {},
        actors: actorCommand ? { viewer: sourceActor } : {},
        system:
          scenario === 'source'
            ? { afterRefusal }
            : { replayCommand: ordinarySource, afterRefusal },
      },
    );
    const contracts: Readonly<
      Record<string, typeof localContract | typeof afterRefusal>
    > = missingCommand
      ? { afterRefusal }
      : { replayCommand: localContract, afterRefusal };
    const aggregateRelease = makeAggregateRelease(
      { name: 'account' },
      {
        version: 2,
        rebuildFrom: sourceRelease,
        models: {},
        actors: actorCommand ? { viewer: localActor } : {},
        system: contracts,
      },
    );
    const localSystem = makeSystem({
      name: 'replay-resolution',
      aggregates: {
        account: {
          releases: { 1: sourceRelease, 2: aggregateRelease },
        },
      },
    });
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_replay',
      commandName: 'replayCommand',
      contractVersion: ordinarySource.version,
      payload: scenario === 'payload' ? '{"unexpected":' : '{}',
      aggregateName: 'account',
      aggregateId: 'acc_replay',
      aggregateVersion: 1,
      aggregateIndex: 1,
      ...(actorCommand
        ? {
            kind: 'actor',
            actorName: 'viewer',
            actorVersion: scenario === 'provenance' ? 99 : 1,
            claims: {
              aggregateId: 'acc_replay',
              userId: scenario === 'claims' ? 42 : 'one',
            },
            nodeId: 'node_replay',
            sessionName: 'viewer',
            pushIndex: 1,
          }
        : { kind: 'system' }),
      outcome: {
        finalizedAt: new Date(1_000),
        result: { _tag: 'Success', success: null },
      },
    };
    const exit = await runInDurableObject(repo, instance =>
      config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: command,
          aggregateRelease,
          key: instance.key,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, localSystem), Effect.exit),
      ),
    );
    expect(programExecutions).toBe(0);
    if (
      scenario === 'missing' ||
      scenario === 'actor' ||
      scenario === 'lineage'
    ) {
      expect(Exit.isSuccess(exit)).toBe(true);
      if (!Exit.isSuccess(exit) || exit.value === undefined) {
        throw new Error('Support refusal was not retained');
      }
      const refused = exit.value;
      expect(refused).toMatchObject({
        operations: [],
        outcome: {
          finalizedAt: command.outcome?.finalizedAt,
          result: {
            _tag: 'Failure',
            failure: {
              code: 'aggregate-contract-unsupported',
            },
          },
        },
      });
      await runInDurableObject(repo, async instance => {
        expect(
          instance.db.select().from(instance.schema.materializationHead).all(),
        ).toMatchObject([
          {
            aggregateIndex: 1,
            dispositionChainHash: refused.dispositionChainHash,
          },
        ]);
        expect(
          instance.db
            .select()
            .from(instance.schema.aggregateVersionChainOutbox)
            .all(),
        ).toHaveLength(1);
        const next: IAdmittedAggregateCommand = {
          id: 'cmd_after_refusal',
          commandName: 'afterRefusal',
          contractVersion: 1,
          payload: '{}',
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'acc_replay',
          aggregateIndex: 2,
          kind: 'system',
          outcome: {
            result: { _tag: 'Success', success: null },
            finalizedAt: new Date(2_000),
          },
        };
        const evaluated = await config.managedRuntime.runPromise(
          materializeCommandTx(instance.db, {
            commitWithRecovery: instance.repoAlarms.commitWithRecovery,
            row: next,
            aggregateRelease,
            key: instance.key,
            mode: 'replay',
            retainedCommand: null,
          }).pipe(Effect.provideService(System, localSystem)),
        );
        expect(evaluated?.outcome.result._tag).toBe('Success');
        expect(
          instance.db.select().from(instance.schema.materializationHead).all(),
        ).toMatchObject([{ aggregateIndex: 2 }]);
      });
      return;
    }
    expect(Exit.isFailure(exit)).toBe(true);
    if (Exit.isFailure(exit)) {
      const reason = exit.cause.reasons[0];
      expect(
        reason !== undefined && Cause.isFailReason(reason)
          ? reason.error
          : undefined,
      ).toMatchObject({
        code:
          scenario === 'source'
            ? 'actor-contract-lineage-unsupported'
            : scenario === 'payload'
              ? 'decode-command-payload-failed'
              : scenario === 'claims'
                ? 'command-claims-unsupported'
                : 'actor-version-unsupported',
      });
    }
    expect(
      await runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.aggregateVersionChainOutbox).all(),
      })),
    ).toEqual({ head: [], outbox: [] });
  },
);

testAccountV1(
  'holds Aggregate release work from an undelivered assignment through the continuation outcome and its follow-on assignment',
  async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    await Effect.runPromise(
      readRpcEnvelope(
        await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
      ),
    );
    const release = { aggregateName: 'account', aggregateVersion: 1 };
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
      const admitted = await chain.admitDirectSystemCommand({
        command: {
          kind: 'system',
          ...release,
          aggregateId,
          commandName: 'requestProbe',
          contractVersion: 1,
          payload: JSON.stringify({ reservationId: 'rsv_unavailable' }),
        },
      });
      expect(admitted.result).toMatchObject({ success: { aggregateIndex: 1 } });
      const recovery = { timeout: 5_000 };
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
            outcome: { result: { _tag: 'Success' } },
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

testAccountV1(
  'rejects unavailable Aggregate invocation input on its pinned release and retains it for recovery',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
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
        for (const [
          enqueueIndex,
          parentCommandId,
          externalContractVersion,
          payload,
          expectedFailure,
        ] of [
          [
            1,
            'cmd_wrong_version',
            2,
            { reservationId: 'rsv_wrong_version' },
            /^external-operation-definition-unavailable$/u,
          ],
          [
            2,
            'cmd_bad_payload',
            1,
            {},
            /Missing key\s+at \["reservationId"\]/u,
          ],
        ] as const) {
          const assignment = {
            enqueueIndex,
            parentCommandId,
            operationIndex: 0,
            externalContractVersion,
            payload,
            externalContractName: 'probeAggregateReservationWork',
            parentAggregateIndex: 1,
          };
          expect((await instance.enqueueInvocation(assignment)).result).toEqual(
            {
              _tag: 'Success',
              success: { acknowledgedEnqueueIndex: enqueueIndex },
            },
          );
          await instance.onAlarm();
          const work = await Promise.allSettled(pending.splice(0));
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
            .orderBy(instance.schema.externalInvocations.enqueueIndex)
            .all()
            .at(-1);
          if (!row) expect.fail('Expected the retained invocation');
          expect(row).toMatchObject({
            parentCommandId,
            operationIndex: 0,
            status: 'running',
            externalOutcome: null,
            submission: null,
          });
          expect(JSON.parse(row.assignment)).toEqual(assignment);
        }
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
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_external/account/1`,
    );
    const executions: string[] = [];
    const contract = makeAggregateContractRelease(
      defineAggregateContract('continueWithoutActor'),
      {
        version: 1,
        payload: {},
        failures: {
          refused: ContractError.schema({ code: 'external-refused' }),
        },
        guard: ({ claims, failures }) =>
          Effect.gen(function* () {
            expect(claims).toBeNull();
            executions.push('guard');
            if (admission === 'refuse') {
              return yield* failures.refused.make({
                message: 'External guard refused',
              });
            }
          }),
        program: ({ claims }) =>
          Effect.sync(() => {
            expect(claims).toBeNull();
            executions.push('program');
          }),
      },
    );
    const aggregateRelease = makeAggregateRelease(
      { name: 'account' },
      {
        version: 1,
        models: {},
        actors: {},
        system: {},
        contracts: { continueWithoutActor: contract },
      },
    );
    const localSystem = makeSystem({
      name: 'claims-free-external-commands',
      aggregates: {
        account: { releases: { 1: aggregateRelease } },
      },
    });
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_claims_free',
      commandName: 'continueWithoutActor',
      contractVersion: 1,
      payload: '{}',
      aggregateName: 'account',
      aggregateId: 'acc_external',
      aggregateVersion: 1,
      aggregateIndex: 1,
      kind: 'system',
      outcome: null,
    };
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
      expect(result?.outcome.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'external-refused' },
      });
      expect(executions).toEqual(['guard']);
    } else {
      expect(result?.outcome.result).toEqual({
        _tag: 'Success',
        success: null,
      });
      expect(executions).toEqual(['guard', 'program']);
    }
    expect(result).toMatchObject({
      kind: 'system',
    });
    expect(result).not.toHaveProperty('claims');
  },
);

testAccountV2.each(['guard', 'program'] as const)(
  'retains an evaluated Aggregate %s refusal and advances replay',
  async phase => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_refused/account/2`,
    );
    const sourceContract = makeAggregateContractRelease(
      defineAggregateContract('refuseReplay'),
      {
        version: 1,
        payload: {},
        failures: { refused: ContractError.schema({ code: 'replay-refused' }) },
        program: () => Effect.void,
      },
    );
    const localContract = upgradeAggregateContractRelease(sourceContract, {
      version: 2,
      guard: ({ failures }) =>
        phase === 'guard'
          ? failures.refused.make({ message: 'Guard refused replay' })
          : Effect.void,
      program: ({ failures }) =>
        failures.refused.make({ message: 'Program refused replay' }),
    });
    const sourceRelease = makeAggregateRelease(
      { name: 'account' },
      {
        version: 1,
        models: {},
        actors: {},
        system: { refuseReplay: sourceContract },
        external: {},
      },
    );
    const aggregateRelease = makeAggregateRelease(
      { name: 'account' },
      {
        version: 2,
        rebuildFrom: sourceRelease,
        models: {},
        actors: {},
        system: { refuseReplay: localContract },
        external: {},
      },
    );
    const localSystem = makeSystem({
      name: 'replay-refusals',
      aggregates: {
        account: {
          releases: { 1: sourceRelease, 2: aggregateRelease },
        },
      },
    });
    const command: IAdmittedAggregateCommand = {
      id: 'cmd_refused',
      commandName: 'refuseReplay',
      contractVersion: 1,
      payload: '{}',
      aggregateName: 'account',
      aggregateId: 'acc_refused',
      aggregateVersion: 1,
      aggregateIndex: 1,
      kind: 'system',
      outcome: {
        finalizedAt: new Date(1_000),
        result: { _tag: 'Success', success: null },
      },
    };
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
    expect(result?.outcome.result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'replay-refused',
        message:
          phase === 'guard' ? 'Guard refused replay' : 'Program refused replay',
      },
    });
    expect(result?.operations).toEqual([]);
    const state = await runInDurableObject(repo, ({ db, schema }) => ({
      head: db.select().from(schema.materializationHead).all(),
      outbox: db.select().from(schema.aggregateVersionChainOutbox).all(),
    }));
    expect(state.head).toMatchObject([{ aggregateIndex: 1 }]);
    expect(state.outbox.map(row => JSON.parse(row.outcome))).toEqual([
      JSON.parse(JSON.stringify(result?.outcome)),
    ]);
  },
);

for (const failure of [
  'missing',
  'failed',
  'invalid',
  'async',
  'refused',
] as const) {
  testAccountV1.each(['original', 'replay'] as const)(
    `handles Aggregate ${failure} payload adaptation during %s execution`,
    async mode => {
      const systemRepo = env.SYSTEM_REPO.getByName('system');
      expect(
        (
          await systemRepo.registerSystemSpec({
            spec: makeSystemSpec({ system }),
          })
        ).result._tag,
      ).toBe('Success');
      const repo = env.AGGREGATE_VERSION_REPO.getByName(
        `avr_${getInstanceSystemId()}/acc_adapter/account/1`,
      );
      let programExecutions = 0;
      const contract = makeAggregateContractRelease(
        defineAggregateContract('adaptPayload'),
        {
          version: 1,
          payload: { value: primitives.integer() },
          program: () =>
            Effect.sync(() => {
              programExecutions += 1;
            }),
        },
      );
      upgradeAggregateContractRelease(contract, {
        version: 2,
        ...(failure === 'missing'
          ? {}
          : {
              down: () =>
                failure === 'refused'
                  ? Effect.succeed(DownAdapterRefused)
                  : failure === 'failed'
                    ? Effect.fail(
                        makeZerospinError('contract-down-adapter-refused'),
                      )
                    : failure === 'invalid'
                      ? Effect.succeed({ value: 1.5 })
                      : Effect.promise(() => Promise.resolve({ value: 0 })),
            }),
      });
      const aggregateRelease = makeAggregateRelease(
        { name: 'account' },
        {
          version: 1,
          models: {},
          actors: {},
          system: { adaptPayload: contract },
          external: {},
        },
      );
      const localSystem = makeSystem({
        name: 'adapter-failures',
        aggregates: {
          account: { releases: { 1: aggregateRelease } },
        },
      });
      const command: IAdmittedAggregateCommand = {
        id: 'cmd_adapter',
        commandName: 'adaptPayload',
        contractVersion: 2,
        payload: '{"value":0}',
        aggregateName: 'account',
        aggregateId: 'acc_adapter',
        aggregateVersion: mode === 'replay' ? 2 : 1,
        aggregateIndex: 1,
        kind: 'system',
        outcome:
          mode === 'replay'
            ? {
                finalizedAt: new Date(1_000),
                result: { _tag: 'Success', success: null },
              }
            : null,
      };
      const exit = await runInDurableObject(repo, instance =>
        config.managedRuntime.runPromise(
          materializeCommandTx(instance.db, {
            commitWithRecovery: instance.repoAlarms.commitWithRecovery,
            row: command,
            aggregateRelease,
            key: instance.key,
            ...(mode === 'original'
              ? { mode }
              : { mode, retainedCommand: null }),
          }).pipe(Effect.provideService(System, localSystem), Effect.exit),
        ),
      );
      if (failure === 'refused' && mode === 'replay') {
        if (!Exit.isSuccess(exit) || exit.value === undefined) {
          expect.fail('Expected a retained release-local refusal');
        }
        expect(exit.value.outcome.result).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'aggregate-contract-unsupported' },
        });
        expect(exit.value.operations).toEqual([]);
        expect(programExecutions).toBe(0);
        const next = await runInDurableObject(repo, instance =>
          config.managedRuntime.runPromise(
            materializeCommandTx(instance.db, {
              commitWithRecovery: instance.repoAlarms.commitWithRecovery,
              row: {
                ...command,
                id: 'cmd_after_refusal',
                contractVersion: 1,
                aggregateIndex: 2,
              },
              aggregateRelease,
              key: instance.key,
              mode: 'replay',
              retainedCommand: null,
            }).pipe(Effect.provideService(System, localSystem)),
          ),
        );
        expect(next?.outcome.result._tag).toBe('Success');
        expect(programExecutions).toBe(1);
        expect(
          await runInDurableObject(repo, ({ db, schema }) =>
            db.select().from(schema.materializationHead).all(),
          ),
        ).toMatchObject([{ aggregateIndex: 2 }]);
        return;
      }
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit) && failure === 'async') {
        expect(
          exit.cause.reasons.some(
            reason =>
              Cause.isDieReason(reason) &&
              Cause.isAsyncFiberError(reason.defect),
          ),
        ).toBe(true);
      }
      if (Exit.isFailure(exit) && failure !== 'async') {
        const reason = exit.cause.reasons[0];
        expect(
          reason !== undefined && Cause.isFailReason(reason)
            ? reason.error
            : undefined,
        ).toMatchObject({
          code:
            failure === 'refused'
              ? 'contract-down-adapter-refused'
              : failure === 'missing'
                ? 'contract-payload-adapter-missing'
                : failure === 'failed'
                  ? 'contract-payload-adapter-failed'
                  : 'contract-payload-adapter-output-invalid',
        });
      }
      expect(programExecutions).toBe(0);
      expect(
        await runInDurableObject(repo, ({ db, schema }) => ({
          head: db.select().from(schema.materializationHead).all(),
          outbox: db.select().from(schema.aggregateVersionChainOutbox).all(),
        })),
      ).toEqual({ head: [], outbox: [] });
    },
  );
}

describeOutbox?.('Aggregate external operation outbox', () => {
  let source: ReturnType<typeof env.AGGREGATE_CHAIN.getByName>;
  const original = {
    commandName: 'dispatchWork',
    contractVersion: 1,
    payload: JSON.stringify({
      reservationId: 'rsv_parent',
      expiresAt: 60_000,
      aggregateId: 'acc_destination',
    }),
    aggregateName: 'account',
    aggregateId: 'acc_external',
    aggregateVersion: 1,
    kind: 'actor',
    actorName: 'viewer',
    actorVersion: 1,
    claims: { aggregateId: 'acc_external', userId: 'one' },
    nodeId: 'node_aggregate_external',
    sessionName: 'viewer',
    pushIndex: 1,
  } as const;
  const prepareParent = () =>
    runInDurableObject(source, async ({ db, key }, { storage }) => {
      // This trusted internal admission proves retained input, not Actor authorization.
      const admitted = await config.managedRuntime.runPromise(
        makeTx('fixture.appendAggregateParent')(function* (
          tx: ITx<typeof aggregateChainDbConfig>,
        ) {
          return yield* appendAggregateCommand(tx, original);
        })(db),
      );
      const operations: Extract<
        IEvaluatedAggregateCommand['operations'][number],
        { operationName: 'external' }
      >[] = [];
      for (const operationIndex of [2, 7]) {
        const prepared = await config.managedRuntime.runPromise(
          aggregateExternalProbeDefinition1.externalOperation
            .make({
              payload: {
                reservationId: `rsv_aggregate_${operationIndex}`,
              },
            })
            .pipe(
              Effect.flatMap(operation =>
                prepareAggregateExternalOperation({
                  aggregateRelease: system.aggregates.account.releases[1],

                  operationIndex,
                  operation,
                }),
              ),
            ),
        );
        operations.push({
          operationName: 'external',
          operationIndex,
          externalContractName: prepared.externalContractName,
          externalContractVersion: prepared.externalContractVersion,
          payload: prepared.payload,
        });
      }
      await storage.deleteAlarm();
      const outcome: IEvaluatedAggregateCommand['outcome'] = {
        result: { _tag: 'Success', success: null },
        finalizedAt: new Date('2026-10-23T12:00:00Z'),
      };
      const evaluated: IEvaluatedAggregateCommand = {
        ...admitted,
        outcome,
        operations,
        dispositionChainHash: advanceDispositionChainHash({
          previousDispositionChainHash: genesisDispositionChainHash(),
          aggregateIndex: admitted.aggregateIndex,
          commandId: admitted.id,
          outcome,
        }),
      };
      expect(key.aggregateId).toBe(original.aggregateId);
      return evaluated;
    });

  beforeEach(async () => {
    await reset();
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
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

  it('delivers a version repo invocation with an independent cursor for each addressed Aggregate instance', async () => {
    for (const [aggregateId, reservationId, childResult] of [
      ['acc_first', 'rsv_probe', { _tag: 'Success' }],
      [
        'acc_second',
        'rsv_refused',
        { _tag: 'Failure', failure: { code: 'aggregate-probe-refused' } },
      ],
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
      const call = await chain.executeDirectSystemCommand({
        command: {
          kind: 'system',
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId,
          commandName: 'requestProbe',
          contractVersion: 1,
          payload: JSON.stringify({ reservationId }),
        },
      });
      const parent = (await repo.awaitEvaluatedCommand({ aggregateIndex: 1 }))
        .result;
      if (parent._tag !== 'Success') {
        expect.fail('Expected the evaluated Aggregate parent');
      }
      const operation = parent.success.operations[0];
      if (operation?.operationName !== 'external') {
        expect.fail('Expected the parent to emit the probe');
      }
      expect(parent.success.outcome.result._tag).toBe('Success');
      expect(call.result).toEqual({
        _tag: 'Success',
        success: parent.success.outcome,
      });
      const reply = (await chain.getAggregateCommand({ aggregateIndex: 2 }))
        .result;
      if (reply._tag !== 'Success' || !reply.success) {
        throw new Error('Expected the admitted Aggregate continuation');
      }
      expect(reply.success).toMatchObject({
        externalOrigin: {
          parentCommandId: parent.success.id,
          operationIndex: operation.operationIndex,
        },
        aggregateId,
        aggregateVersion: 1,
        commandName: 'recordAggregateProbe',
        payload: JSON.stringify({
          reservationId,
          observation: 'completed',
        }),
        outcome: { result: childResult },
      });
      await expect
        .poll(
          async () =>
            (
              await repo.inspectInvocation({
                parentCommandId: parent.success.id,
                operationIndex: operation.operationIndex,
              })
            ).result,
        )
        .toMatchObject({
          success: { acknowledgedEnqueueIndex: 1, invocation: null },
        });
    }
  });

  it('retains and resends the Aggregate submission when its acknowledgement names the parent index', async () => {
    const destination = {
      aggregateName: 'account',
      aggregateVersion: 1,
      aggregateId: original.aggregateId,
    };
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
    const recovery = { timeout: 5_000 };
    let position: typeof ExternalOperationPositionSchema.Type;
    try {
      expect(
        (
          await source.admitDirectSystemCommand({
            command: {
              kind: 'system',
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

  describe('release retirement', () => {
    const release = { aggregateName: 'account', aggregateVersion: 1 };
    const parent = {
      kind: 'system',
      ...release,
      aggregateId: 'acc_external',
      commandName: 'requestProbe',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_mapper_failure' }),
    } as const;

    it('redelivers a published mapper failure at its original Aggregate index after retirement', async () => {
      const catalog = env.SYSTEM_REPO.getByName('system');
      expect(
        (await source.executeDirectSystemCommand({ command: parent })).result,
      ).toMatchObject({ success: { result: { _tag: 'Success' } } });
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
          { timeout: 5_000 },
        )
        .toEqual({ compactedThroughIndex: 2, commands: [] });

      const child = await Effect.runPromise(
        readRpcEnvelope(
          await source.getAggregateCommand({ aggregateIndex: 2 }),
        ),
      );
      if (child?.kind !== 'system' || child.payloadFailure === undefined) {
        expect.fail(
          'Expected the published Aggregate continuation with its original payloadFailure',
        );
      }
      const {
        id: _id,
        externalOrigin: position,
        aggregateIndex,
        outcome,
        payloadFailure,
        ...command
      } = child;
      if (!position) {
        expect.fail('Expected the published external operation position');
      }
      expect(command).toMatchObject({
        commandName: 'recordAggregateProbe',
        payload: null,
      });
      expect(payloadFailure.code).toBe('external-continuation-payload-failed');
      expect(outcome?.result).toEqual({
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
        .poll(async () => (await catalog.retireRelease(release)).result, {
          timeout: 5_000,
        })
        .toEqual({
          _tag: 'Success',
          success: { status: 'retired', release },
        });
      expect(
        (await source.admitDirectSystemCommand({ command: parent })).result,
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
      const deliver = Promise.withResolvers<void>();
      const admit = AggregateChain.prototype.admitExternalContinuation;
      using admissions = vi
        .spyOn(AggregateChain.prototype, 'admitExternalContinuation')
        .mockImplementationOnce(
          async function (this: AggregateChain, submission) {
            await deliver.promise;
            return admit.call(this, submission);
          },
        );
      const waiting = source.executeDirectSystemCommand({ command: parent });
      try {
        await expect
          .poll(() => admissions.mock.calls.length, { timeout: 5_000 })
          .toBe(1);
        const submission = admissions.mock.calls[0]![0];
        if (!submission.failure) {
          expect.fail('Expected the Aggregate mapper failure');
        }
        const competing = {
          ...submission,
          failure: { ...submission.failure, message: 'Changed mapper failure' },
        };
        const { aggregateIndex } = await Effect.runPromise(
          readRpcEnvelope(await source.admitExternalContinuation(competing)),
        );
        expect(aggregateIndex).toBe(2);
        deliver.resolve();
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
          .poll(async () => (await catalog.retireRelease(release)).result, {
            timeout: 5_000,
          })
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
        deliver.resolve();
        await waiting;
      }
    });
  });

  it('admits an external continuation once and compares its original mapper failure after compaction', async () => {
    await runInDurableObject(source, ({ db }) =>
      config.managedRuntime.runPromise(
        makeTx('fixture.appendParent')(function* (
          tx: ITx<typeof aggregateChainDbConfig>,
        ) {
          yield* appendAggregateCommand(tx, {
            kind: 'system',
            aggregateName: 'account',
            aggregateId: 'acc_external',
            aggregateVersion: 1,
            commandName: 'recordAggregateProbe',
            contractVersion: 1,
            payload: JSON.stringify({
              reservationId: 'rsv_redelivery',
              observation: 'parent',
            }),
          });
        })(db),
      ),
    );
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const parent = await Effect.runPromise(
      readRpcEnvelope(await source.getAggregateCommand({ aggregateIndex: 1 })),
    );
    if (!parent) expect.fail('Expected the parent admission');
    const position = { parentCommandId: parent.id, operationIndex: 0 };
    const command = {
      kind: 'system',
      aggregateName: 'account',
      aggregateVersion: 1,
      aggregateId: 'acc_external',
      commandName: 'recordAggregateProbe',
      contractVersion: 1,
      payload: null,
    } as const;
    const failure = {
      _tag: 'ZerospinError',
      code: 'external-continuation-payload-failed',
      message: 'Mapping failed',
      status: null,
      extra: null,
    } as const;
    const submission = {
      ...position,
      parentAggregateIndex: 1,
      command,
      failure,
    };
    await runInDurableObject(source, ({ db, schema }) => {
      db.insert(schema.externalInvocationProgress)
        .values({
          aggregateVersion: 1,
          lastEnqueueIndex: 1,
          acknowledgedEnqueueIndex: 1,
        })
        .run();
      db.insert(schema.pendingExternalOperations)
        .values({
          ...position,
          parentAggregateIndex: 1,
          aggregateVersion: 1,
          externalContractName: 'probeAggregateReservationWork',
          externalContractVersion: 1,
          enqueueIndex: 1,
        })
        .run();
      db.run(
        sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF outcome ON commands WHEN OLD.aggregateIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`,
      );
    });
    expect(
      (
        await source.admitExternalContinuation({
          ...submission,
          parentAggregateIndex: 7,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'external-continuation-assignment-mismatch' },
    });
    await runInDurableObject(source, async ({ db, key, schema }) => {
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
            commitWithRecovery: effect => effect,
            readPage: () =>
              Effect.die('Expected the pending Aggregate assignment'),
          }),
        ),
      );
      if (!Exit.isFailure(exit)) {
        expect.fail('Expected assignment deletion to fail');
      }
      expect(Cause.pretty(exit.cause)).toContain('pendingExternalOperations');
      expect(
        db.select().from(schema.commandProgress).get()?.admittedThroughIndex,
      ).toBe(1);
      expect(
        db.select().from(schema.pendingExternalOperations).all(),
      ).toMatchObject([{ ...position }]);
      db.run(sql`DROP TRIGGER fail_assignment_deletion`);
    });
    expect((await source.admitExternalContinuation(submission)).result).toEqual(
      { _tag: 'Success', success: { aggregateIndex: 2 } },
    );
    for (const history of ['retained', 'published']) {
      if (history === 'published') {
        await runInDurableObject(source, ({ db }) => {
          db.run(sql`DROP TRIGGER hold_child_outcome`);
        });
        await expect
          .poll(
            () =>
              runInDurableObject(
                source,
                ({ db, schema }) =>
                  db.select().from(schema.commandProgress).get()
                    ?.compactedThroughIndex,
              ),
            { timeout: 5_000 },
          )
          .toBe(2);
      }
      expect(
        (await source.admitExternalContinuation(submission)).result,
      ).toEqual({ _tag: 'Success', success: { aggregateIndex: 2 } });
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
    }
  });

  it('allocates contiguous enqueue indexes for sparse Aggregate operation indexes in the outcome commit', async () => {
    const evaluated = await prepareParent();
    const operations = evaluated.operations.filter(
      operation => operation.operationName === 'external',
    );
    const [first, second] = operations;
    if (!first || !second) expect.fail('Expected two external operations');
    await runInDurableObject(source, ({ db, key, schema }) => {
      expect(() =>
        recordOriginalCommandOutcomeTx(
          db,
          [1],
          [
            {
              ...evaluated,
              operations: [
                first,
                { ...second, operationIndex: first.operationIndex },
              ],
            },
          ],
          key,
        ),
      ).toThrow();
      expect(db.select().from(schema.commands).all()).toMatchObject([
        { outcome: null },
      ]);
      expect(
        db.select().from(schema.commandProgress).get()?.finalizedThroughIndex,
      ).toBe(0);
      expect(db.select().from(schema.externalInvocationProgress).all()).toEqual(
        [],
      );
      expect(db.select().from(schema.externalOperationOutbox).all()).toEqual(
        [],
      );

      recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
      recordOriginalCommandOutcomeTx(db, [1], [evaluated], key);
      for (const [changed, code] of [
        [
          { ...evaluated, payload: '{}' },
          'aggregate-original-receipt-identity-mismatch',
        ],
        [
          {
            ...evaluated,
            outcome: {
              ...evaluated.outcome,
              finalizedAt: new Date(
                evaluated.outcome.finalizedAt.getTime() + 1,
              ),
            },
          },
          'aggregate-original-output-mismatch',
        ],
      ] as const) {
        expect(() =>
          recordOriginalCommandOutcomeTx(db, [1], [changed], key),
        ).toThrowError(expect.objectContaining({ code }));
      }
      expect(
        db
          .select()
          .from(schema.externalOperationOutbox)
          .orderBy(schema.externalOperationOutbox.enqueueIndex)
          .all(),
      ).toEqual(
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
      expect(
        db.select().from(schema.externalInvocationProgress).all(),
      ).toMatchObject([
        {
          aggregateVersion: 1,
          lastEnqueueIndex: 2,
          acknowledgedEnqueueIndex: 0,
        },
      ]);
    });
  });
});
