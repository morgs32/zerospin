import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { decodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { ExternalOperationPositionSchema } from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { ExternalOutcomeSchema } from '@zerospin/core/contracts/ExternalOutcomeSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { ITx } from '@zerospin/core/drizzle/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { OwnerReleaseIdentitySchema } from '@zerospin/core/system/ownerReleaseDeployment';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as aggregateFinalization from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommandRows';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import * as shapeIds from '@zerospin/shapes';
import { primitives } from '@zerospin/shapes';
import { getAggregateVersionRepo } from '@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
  readExecutingSystemSpec,
} from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import {
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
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
import { prepareAggregateReplayInputForRelease } from '../../src/aggregateReplayAdapter/prepareAggregateReplayInputForRelease.ts';
import { prepareAggregateReplaySource } from '../../src/aggregateReplayAdapter/prepareAggregateReplaySource.ts';
import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
import { decodeAggregateEvaluatedCommandRow } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { materializeCommandTx } from '../../src/AggregateVersionRepo/materializeCommandTx.ts';
import { prepareAggregateExternalOperation } from '../../src/externalOperations/prepareExternalOperation.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { forwardSessionSocket } from '../../src/SystemRepo/handleFetch/forwardSessionSocket.ts';
import { isWorkerdProject, testIn } from '../workerdProject.ts';

import { accountV2 } from './accountV2.ts';
import { readAggregateExternalAttempts } from './aggregateExternalProbeControls.ts';
import { bookerV1 } from './bookerV1.ts';
import type { GameReplayWriter } from './gameReplayWriter.ts';
import { payment } from './paymentV1.ts';
import { recordCheckoutAuthorization } from './recordCheckoutAuthorizationV1.ts';
import { recordReservation } from './recordReservationV1.ts';
import { accountV1 as replaySource } from './replay/accountV1.ts';
import { accountV2 as aggregateRelease } from './replay/accountV2.ts';
import { payloadAdapter } from './replay/adaptPayloadV2.ts';
import { authenticate, authorize } from './replay/memberV1.ts';
import { program as replayProgram } from './replay/program.ts';
import { teamV1 } from './replay/teamV1.ts';
import { teamV2 } from './replay/teamV2.ts';
import { teamV3 } from './replay/teamV3.ts';
import { teamV4 } from './replay/teamV4.ts';
import config, {
  pinnedOlderConfig,
  pinnedStableConfig,
  system,
} from './system.ts';

const testPinnedOwners = testIn('aggregate-adapter-failures-pinned');
const pinnedRebuild = 'aggregate-adapter-failures-pinned-rebuild';
const testPinnedRebuild = testIn(pinnedRebuild);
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
const readFrozenInput = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ payload: Schema.Json, outcome: ExternalOutcomeSchema }),
  ),
  { onExcessProperty: 'error' },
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
  if (
    !isWorkerdProject('aggregate-adapter-failures-pinned') &&
    !isWorkerdProject(pinnedRebuild)
  ) {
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
  const olderSystem = pinnedOlderConfig().system;
  const pinnedSystem = pinnedStableConfig().system;
  const repos = checkoutRepos();
  const { systemRepo } = repos;
  for (const spec of [
    makeSystemSpec({ system: olderSystem }),
    makeSystemSpec({ system: pinnedSystem }),
  ]) {
    await Effect.runPromise(
      readRpcEnvelope(await systemRepo.registerSystemSpec({ spec })),
    );
  }
  await Effect.runPromise(readRpcEnvelope(await systemRepo.initialize()));
  return { ...repos, olderSystem, pinnedSystem };
}

function checkoutRepos() {
  const systemId = getInstanceSystemId();
  const { aggregateId, aggregateName } = checkout;
  const key = { systemId, aggregateName, aggregateId };
  const path = `${systemId}/${aggregateId}/${aggregateName}`;
  const systemRepo = env.PINNED_SYSTEM_REPO.getByName('system');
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
    systemRepo,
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
  repo: { getRepoTableRows(props: { tableName: string }): Promise<unknown> },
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
    for (const owner of [owners.olderSystem, owners.pinnedSystem]) {
      expect(
        owner.aggregates.checkout.releases[1].external.paymentRequest,
      ).toBeDefined();
    }

    const paymentId = 'pay_pinned';
    const parent = await chain.admitDirectCommand({
      command: {
        ...checkout,
        origin: 'direct',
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
        origin: 'continuation',
        commandName: 'recordPayment',
        contractVersion: 1,
        aggregateVersion: 2,
        outcome: success,
      });
    const child = await owners.readChain(2);
    assert(child?.payload);
    const original = await Effect.runPromise(
      readRpcEnvelope(await chain.executeCommand({ aggregateIndex: 1 })),
    );
    const operation = original.operations.find(
      item => item.operationName === 'external',
    );
    assert(operation);
    expect(child).toMatchObject({
      aggregateIndex: 2,
      sourceIndex: original.aggregateIndex,
      operationIndex: operation.operationIndex,
    });
    expect(child.id).not.toBe(original.id);
    expect(child).not.toHaveProperty('parentCommandId');
    expect(readFrozenInput(child.payload)).toEqual({
      payload: { paymentId },
      outcome: {
        _tag: 'Success',
        success: 'declined',
        recordedAt: expect.any(Date),
      },
    });
    await expect
      .poll(() => owners.readDestination(1), recovery)
      .toMatchObject({ commandName: 'createReservation', outcome: success });
    const reservation = await owners.readDestination(1);
    await expect
      .poll(() => readHistory(owners.olderHistory, 2), recovery)
      .toMatchObject({
        id: child.id,
        sourceIndex: original.aggregateIndex,
        operationIndex: operation.operationIndex,
        payload: child.payload,
        outcome: success,
      });
    for (const [repo, decision] of [
      [older, 'declined on checkout@1'],
      [newer, 'declined on checkout@2'],
    ] as const) {
      expect(
        await readRows(repo, getTableName(payment.drizzleSchema)),
      ).toMatchObject([{ id: paymentId, decision, commandId: child.id }]);
      expect(await readRows(repo, 'materializationHead')).toMatchObject([
        { aggregateIndex: 2 },
      ]);
    }
    expect(await providerCalls()).toEqual([
      expect.stringMatching(/^provider\/payment\/2\/pay_pinned\//),
    ]);
    expect(await owners.readDestination(1)).toEqual(reservation);
    expect(await owners.readDestination(2)).toBeNull();
  },
  30_000,
);

type ICheckoutContinuation = Extract<
  IAdmittedAggregateCommand,
  { readonly origin: 'continuation' }
>;

async function readFrozenCheckoutContinuations(
  owners: ReturnType<typeof checkoutRepos>,
  parent: IEvaluatedAggregateCommand,
) {
  const reservationOperation = parent.operations.find(
    operation => operation.operationName === 'command',
  );
  const authorizationOperation = parent.operations.find(
    operation => operation.operationName === 'external',
  );
  assert(reservationOperation && authorizationOperation);
  await expect
    .poll(() => owners.readChain(3), recovery)
    .toMatchObject({
      origin: 'continuation',
      outcome: success,
    });
  const children = await Promise.all([
    owners.readChain(2),
    owners.readChain(3),
  ]);
  const reserved = children.find(
    child => child?.origin === 'continuation' && 'declaration' in child,
  );
  const authorized = children.find(
    child => child?.origin === 'continuation' && !('declaration' in child),
  );
  assert(reserved?.origin === 'continuation' && reserved.payload);
  assert(authorized?.origin === 'continuation' && authorized.payload);
  const destination = await owners.readDestination(1);
  assert(destination?.origin === 'operation');
  expect(destination).toMatchObject({
    commandName: 'createReservation',
    outcome: success,
  });
  expect(
    Schema.decodeUnknownSync(recordReservation.continuationCodec)(
      reserved.payload,
    ),
  ).toEqual({
    payload: { reservationId: 'rsv_checkout', expiresAt: 60_000 },
    outcome: destination.outcome,
  });
  expect(
    Schema.decodeUnknownSync(recordCheckoutAuthorization.continuationCodec)(
      authorized.payload,
    ),
  ).toEqual({
    payload: { paymentId: 'pay_authorization' },
    outcome: { _tag: 'Success', success: 40, recordedAt: expect.any(Date) },
  });
  for (const [child, operation] of [
    [reserved, reservationOperation],
    [authorized, authorizationOperation],
  ] as const) {
    expect(child).toMatchObject({
      aggregateVersion: 1,
      sourceIndex: 1,
      operationIndex: operation.operationIndex,
      outcome: success,
    });
    expect(child.id).not.toBe(parent.id);
    expect(child).not.toHaveProperty('parentCommandId');
    await expect
      .poll(
        () => readHistory(owners.olderHistory, child.aggregateIndex),
        recovery,
      )
      .toMatchObject({
        id: child.id,
        aggregateIndex: child.aggregateIndex,
        sourceIndex: child.sourceIndex,
        operationIndex: child.operationIndex,
        payload: child.payload,
        outcome: child.outcome,
      });
  }
  return {
    reserved: { ...reserved, payload: reserved.payload },
    authorized: { ...authorized, payload: authorized.payload },
    destination,
  };
}

async function expectFrozenCheckoutReplay(
  { older, newer, newerHistory }: ReturnType<typeof checkoutRepos>,
  reserved: ICheckoutContinuation,
  authorized: ICheckoutContinuation,
) {
  for (const child of [reserved, authorized]) {
    await expect
      .poll(() => readHistory(newerHistory, child.aggregateIndex), recovery)
      .toMatchObject({
        id: child.id,
        aggregateIndex: child.aggregateIndex,
        sourceIndex: child.sourceIndex,
        operationIndex: child.operationIndex,
        payload: child.payload,
        outcome: child.outcome,
        operations: [{ operationName: 'create' }],
      });
  }
  for (const [repo, decision] of [
    [older, 'authorized 40 on checkout@1'],
    [newer, 'authorized 40 on checkout@2'],
  ] as const) {
    const rows = await readRows(repo, getTableName(payment.drizzleSchema));
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'pay_rsv_checkout',
          decision: 'reserved for 60000',
          commandId: reserved.id,
        }),
        expect.objectContaining({
          id: 'pay_authorization',
          decision,
          commandId: authorized.id,
        }),
      ]),
    );
    expect(await readRows(repo, 'materializationHead')).toMatchObject([
      { aggregateIndex: 3 },
    ]);
  }
}

testPinnedOwners(
  'replays frozen command and external children after the Aggregate branch removes their declarations',
  async () => {
    // Fix the branch prefix through the parent before the Chain delivers its work.
    using alarm = vi
      .spyOn(AggregateChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    using reservationAdmissions = vi.spyOn(
      ServiceChain.prototype,
      'admitFromAggregateChain',
    );
    const owners = await pinnedCheckout();
    const { chain, newer, olderHistory, newerHistory } = owners;
    const originalRelease = owners.olderSystem.aggregates.checkout.releases[1];
    const branchedRelease = owners.pinnedSystem.aggregates.checkout.releases[2];
    for (const release of [originalRelease, branchedRelease]) {
      expect(release.contracts).not.toHaveProperty('recordReservation');
      expect(release.contracts).not.toHaveProperty(
        'recordCheckoutAuthorization',
      );
    }
    expect(branchedRelease.extensions).not.toHaveProperty('settleCheckout');
    expect(branchedRelease.external).not.toHaveProperty(
      'checkoutAuthorization',
    );
    const input = {
      ...checkout,
      aggregateVersion: 1,
      origin: 'direct',
      commandName: 'settleCheckout',
      contractVersion: 1,
      payload: '{"paymentId":"pay_authorization","expiresAt":60000}',
    } as const;
    expect(
      (await chain.admitDirectCommand({ command: input })).result,
    ).toMatchObject({ success: { aggregateIndex: 1 } });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    expect((await newer.awaitStartup()).result._tag).toBe('Success');
    expect(await readRows(newer, 'branchImport')).toMatchObject([
      { caughtUpThrough: 1, acknowledged: true },
    ]);
    expect(await readRows(newer, getTableName(payment.drizzleSchema))).toEqual(
      [],
    );
    expect(await owners.readChain(2)).toBeNull();
    const parent = await readHistory(olderHistory, 1);
    assert(parent);
    expect(await readHistory(newerHistory, 1)).toEqual(parent);

    // V1 continues serving originals and history while replay preparation
    // through either release's HTTP adapter is unavailable.
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    alarm.mockRestore();
    await chain.onAlarm();
    const { reserved, authorized, destination } =
      await readFrozenCheckoutContinuations(owners, parent);
    await expectFrozenCheckoutReplay(owners, reserved, authorized);
    expect(await owners.readChain(4)).toBeNull();
    const calls = await providerCalls();
    expect(calls).toEqual([
      expect.stringMatching(/^provider\/authorization\/1\//),
    ]);
    expect(await owners.readDestination(2)).toBeNull();

    const current = { ...input, aggregateVersion: 2, contractVersion: 2 };
    for (const child of [reserved, authorized]) {
      expect(
        (
          await chain.admitDirectCommand({
            command: {
              ...current,
              commandName: child.commandName,
              contractVersion: child.contractVersion,
              payload: child.payload,
            },
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'command-admission-grant-invalid' },
      });
    }
    expect(
      (await chain.admitDirectCommand({ command: current })).result,
    ).toMatchObject({ success: { aggregateIndex: 4 } });
    expect((await chain.executeCommandsThrough(4)).result._tag).toBe('Success');
    expect(
      (await chain.executeCommand({ aggregateIndex: 4 })).result,
    ).toMatchObject({
      success: {
        outcome: success,
        operations: [
          { operationName: 'create', resourceId: 'chs_pay_authorization' },
        ],
      },
    });
    expect(await owners.readChain(5)).toBeNull();
    expect(await providerCalls()).toEqual(calls);
    expect(reservationAdmissions).toHaveBeenCalledTimes(1);
    expect(await owners.readDestination(1)).toEqual(destination);
    expect(await owners.readDestination(2)).toBeNull();
  },
  30_000,
);

testPinnedRebuild(
  'cold rebuilds finalized Aggregate history after both continuation declarations are withdrawn',
  async () => {
    using reservationAdmissions = vi.spyOn(
      ServiceChain.prototype,
      'admitFromAggregateChain',
    );
    const owners = checkoutRepos();
    const { chain, newer, olderHistory, newerHistory, systemRepo } = owners;
    const originalSpec = makeSystemSpec({ system: pinnedOlderConfig().system });
    const rebuildSpec = readExecutingSystemSpec();
    const ownerReleases = listPinnedOwnerReleases();
    const selectSpec = (spec: typeof originalSpec) => {
      env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
      configureServingSystemSpec(JSON.stringify({ spec, ownerReleases }));
    };
    const rebuildRelease = rebuildSpec.aggregates.checkout!.releases[2]!;
    expect(rebuildRelease.rebuildFrom).toBe(1);
    expect(rebuildRelease.extensions?.settleCheckout).toBeUndefined();
    expect(rebuildRelease.external).not.toHaveProperty('checkoutAuthorization');
    const command = {
      ...checkout,
      aggregateVersion: 1,
      origin: 'direct',
      commandName: 'settleCheckout',
      contractVersion: 1,
      payload: '{"paymentId":"pay_authorization","expiresAt":60000}',
    } as const;

    try {
      // Complete V1's original work before registering V2.
      selectSpec(originalSpec);
      expect(
        (await systemRepo.registerSystemSpec({ spec: originalSpec })).result,
      ).toMatchObject(success);
      expect((await systemRepo.initialize()).result).toMatchObject(success);
      expect(
        (await chain.admitDirectCommand({ command })).result,
      ).toMatchObject({ success: { aggregateIndex: 1 } });
      expect((await chain.executeCommandsThrough(1)).result).toMatchObject(
        success,
      );
      const parent = await vi.waitFor(async () => {
        const published = await readHistory(olderHistory, 1);
        assert(published);
        return published;
      }, recovery);
      const { reserved, authorized, destination } =
        await readFrozenCheckoutContinuations(owners, parent);
      const calls = await providerCalls();
      expect(calls).toEqual([
        expect.stringMatching(/^provider\/authorization\/1\//),
      ]);
      expect(reservationAdmissions).toHaveBeenCalledTimes(1);
      expect(await owners.readChain(4)).toBeNull();

      // V2 can read published V1 history while source replay preparation is unavailable.
      await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
      selectSpec(rebuildSpec);
      expect(
        (await systemRepo.registerSystemSpec({ spec: rebuildSpec })).result,
      ).toMatchObject(success);
      expect((await chain.enrollAggregateReleases()).result).toMatchObject(
        success,
      );
      expect(
        (await chain.prepareAggregatePredecessor({ aggregateVersion: 2 }))
          .result,
      ).toMatchObject({
        success: { aggregateVersion: 1, aggregateIndex: 3 },
      });
      expect((await newer.awaitStartup()).result).toMatchObject(success);
      expect(await readHistory(newerHistory, 1)).toMatchObject({
        id: parent.id,
        aggregateIndex: 1,
        payload: parent.payload,
        outcome: parent.outcome,
        operations: [
          { operationName: 'create', resourceId: 'chs_pay_authorization' },
        ],
      });
      await expectFrozenCheckoutReplay(owners, reserved, authorized);
      for (const child of [reserved, authorized]) {
        expect(
          (
            await chain.admitDirectCommand({
              command: {
                ...command,
                aggregateVersion: 2,
                commandName: child.commandName,
                contractVersion: child.contractVersion,
                payload: child.payload,
              },
            })
          ).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'command-admission-grant-invalid' },
        });
      }
      expect(await owners.readChain(4)).toBeNull();
      expect(await providerCalls()).toEqual(calls);
      expect(reservationAdmissions).toHaveBeenCalledTimes(1);
      expect(await owners.readDestination(1)).toEqual(destination);
      expect(await owners.readDestination(2)).toBeNull();
    } finally {
      await env.PINNED_PROVIDER.delete('replay-source-unavailable');
      selectSpec(rebuildSpec);
    }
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
      origin: 'direct',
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
    const operation = parent.operations.find(
      item => item.operationName === 'external',
    );
    assert(operation);
    await expect
      .poll(() => owners.readChain(2), recovery)
      .toMatchObject({
        ...checkout,
        origin: 'continuation',
        sourceIndex: parent.aggregateIndex,
        operationIndex: operation.operationIndex,
        commandName: 'recordPayment',
        contractVersion: 1,
      });
    expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
    expect(
      (await newer.readEvaluatedCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({ success: { outcome: success } });
    const child = await owners.readChain(2);
    assert(child?.payload);
    expect(readFrozenInput(child.payload)).toEqual({
      payload: { paymentId: 'pay_review' },
      outcome: {
        _tag: 'Failure',
        failure: {
          _tag: 'ExternalRequestFailure',
          code: 'external-request-failed',
          message: 'External request ended without a usable response',
        },
        recordedAt: expect.any(Date),
      },
    });
    await expect
      .poll(() => readHistory(owners.olderHistory, 1), recovery)
      .toMatchObject({
        commandName: 'requestPayment',
        outcome: {
          _tag: 'Failure',
          failure: { code: 'aggregate-contract-unsupported' },
        },
      });
    await expect
      .poll(() => readHistory(owners.olderHistory, 2), recovery)
      .toMatchObject({
        id: child.id,
        payload: child.payload,
        outcome: success,
      });
    for (const [repo, decision] of [
      [older, 'external-request-failed on checkout@1'],
      [newer, 'external-request-failed on checkout@2'],
    ] as const) {
      expect(
        await readRows(repo, getTableName(payment.drizzleSchema)),
      ).toMatchObject([{ id: 'pay_review', decision, commandId: child.id }]);
    }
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
    assert(finalized?.origin === 'direct' && finalized.outcome);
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

    expect(await providerCalls()).toEqual([
      expect.stringMatching(/^provider\/payment\/2\/pay_review\//),
    ]);
    await expect
      .poll(() => owners.readDestination(1), recovery)
      .toMatchObject({ commandName: 'createReservation', outcome: success });
    expect(await owners.readDestination(2)).toBeNull();
  },
  30_000,
);

testPinnedOwners(
  'replays versioned Checkout Actor access through the pinned source at the same contract version',
  async () => {
    const { chain, older, newer, readChain, olderHistory, newerHistory } =
      await pinnedCheckout();
    expect((await older.awaitStartup()).result._tag).toBe('Success');
    expect((await newer.awaitStartup()).result._tag).toBe('Success');

    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    for (const [aggregateIndex, userId, noteId, entitlement] of [
      [1, 'new-alice', 'chs_alice', 'legacy'],
      [2, 'new-nova', 'chs_nova', 'modern-only'],
      [3, 'new-charlie', 'chs_charlie', 'legacy'],
    ] as const) {
      const command = {
        ...checkout,
        origin: 'direct',
        actorName: 'recorder',
        actorVersion: 2,
        claims: { identity: { userId } },
        commandName: 'recordCheckoutNote',
        contractVersion: 1,
        payload: JSON.stringify({ noteId }),
      } as const;
      expect(
        (await chain.admitDirectCommand({ command })).result,
      ).toMatchObject({ success: { aggregateIndex } });
      const original = await Effect.runPromise(
        readRpcEnvelope(await chain.executeCommand({ aggregateIndex })),
      );
      expect(original).toMatchObject({
        ...command,
        aggregateIndex,
        actorAccess: {
          _tag: 'Authorized',
          access: { entitlement, note: null },
        },
        outcome: success,
        operations: [{ operationName: 'create', resourceId: noteId }],
      });
    }
    expect((await older.catchupCommands(3)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-replay-adapter-failed' },
    });
    expect(await readRows(older, 'checkoutStatus')).toEqual([]);
    expect(await readHistory(olderHistory, 1)).toBeNull();

    await env.PINNED_PROVIDER.delete('replay-source-unavailable');
    expect((await older.catchupCommands(3)).result._tag).toBe('Success');
    for (const [aggregateIndex, noteId] of [
      [1, 'chs_alice'],
      [2, 'chs_nova'],
      [3, 'chs_charlie'],
    ] as const) {
      const original = await readChain(aggregateIndex);
      assert(original?.origin === 'direct' && original.outcome);
      const refused = aggregateIndex === 2;
      await expect
        .poll(() => readHistory(olderHistory, aggregateIndex), recovery)
        .toMatchObject({
          ...original,
          outcome: refused
            ? {
                _tag: 'Failure',
                failure: { code: 'aggregate-contract-unsupported' },
                finalizedAt: original.outcome.finalizedAt,
              }
            : original.outcome,
          operations: refused
            ? []
            : [{ operationName: 'create', resourceId: noteId }],
        });
    }

    const command = {
      ...checkout,
      aggregateVersion: 1,
      origin: 'direct',
      actorName: 'recorder',
      actorVersion: 1,
      claims: { identity: { userId: 'old-bob' } },
      commandName: 'recordCheckoutNote',
      contractVersion: 1,
      payload: '{"noteId":"chs_bob"}',
    } as const;
    expect((await chain.admitDirectCommand({ command })).result).toMatchObject({
      success: { aggregateIndex: 4 },
    });
    const original = await Effect.runPromise(
      readRpcEnvelope(await chain.executeCommand({ aggregateIndex: 4 })),
    );
    assert(original.origin === 'direct');
    expect(original).toMatchObject({
      ...command,
      actorAccess: {
        _tag: 'Authorized',
        access: { canRecord: false, note: null },
      },
      outcome: {
        _tag: 'Failure',
        failure: { code: 'checkout-note-forbidden' },
      },
      operations: [],
    });
    expect((await newer.catchupCommands(4)).result._tag).toBe('Success');
    await expect
      .poll(() => readHistory(newerHistory, 4), recovery)
      .toMatchObject({
        ...command,
        id: original.id,
        aggregateIndex: 4,
        actorAccess: original.actorAccess,
        outcome: { ...success, finalizedAt: original.outcome.finalizedAt },
        operations: [{ operationName: 'create', resourceId: 'chs_bob' }],
      });
    expect(
      (await readRows(older, 'checkoutStatus')).map(row => row.id).sort(),
    ).toEqual(['chs_alice', 'chs_charlie']);
    expect(
      (await readRows(newer, 'checkoutStatus')).map(row => row.id).sort(),
    ).toEqual(['chs_alice', 'chs_bob', 'chs_charlie', 'chs_nova']);
    expect(await providerCalls()).toEqual([]);
  },
  30_000,
);

testPinnedOwners(
  'validates a pinned Checkout Actor denial before recording it on the older release',
  async () => {
    using _alarm = vi
      .spyOn(AggregateChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    const { chain, older, olderHistory } = await pinnedCheckout();
    expect((await older.awaitStartup()).result._tag).toBe('Success');
    const finish = await chain.admitDirectCommand({
      command: {
        ...checkout,
        origin: 'direct',
        commandName: 'finishCheckout',
        contractVersion: 2,
        payload: '{"reason":"completed"}',
      },
    });
    expect(finish.result).toMatchObject({ success: { aggregateIndex: 1 } });
    const admitted = await chain.admitDirectCommand({
      command: {
        ...checkout,
        origin: 'direct',
        actorName: 'recorder',
        actorVersion: 2,
        claims: { identity: { userId: 'new-revoked' } },
        commandName: 'recordCheckoutNote',
        contractVersion: 1,
        payload: '{"noteId":"chs_denied"}',
      },
    });
    expect(admitted.result).toMatchObject({ success: { aggregateIndex: 2 } });
    const original = await Effect.runPromise(
      readRpcEnvelope(await chain.executeCommand({ aggregateIndex: 2 })),
    );
    expect(original).toMatchObject({
      actorAccess: { _tag: 'ActorAccessDenied' },
      outcome: { _tag: 'Failure', failure: { code: 'actor-access-denied' } },
      operations: [],
    });
    expect((await older.catchupCommands(1)).result._tag).toBe('Success');
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    expect((await older.catchupCommands(2)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-replay-adapter-failed' },
    });
    expect(await readRows(older, 'materializationHead')).toMatchObject([
      { aggregateIndex: 1 },
    ]);
    await env.PINNED_PROVIDER.delete('replay-source-unavailable');
    expect((await older.catchupCommands(2)).result._tag).toBe('Success');
    await expect
      .poll(() => readHistory(olderHistory, 2), recovery)
      .toEqual(original);
    expect(await readRows(older, 'checkoutStatus')).toMatchObject([
      { id: 'chs_finished' },
    ]);
    expect(await providerCalls()).toEqual([]);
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
            origin: 'session',
            actorName: 'human',
            actorAccess: { _tag: 'Authorized', access: {} },
            actorVersion: 2,
            claims: {
              aggregateId: key.aggregateId,
              identity: { userId: 'player' },
              identityBindings: {},
              projection: {},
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
              {
                operationIndex: 0,
                operationName: 'update',
                modelName: 'game',
                modelVersion: 1,
                resourceId: 'gam_replay',
                body: JSON.stringify({ attributes: { board: 'X........' } }),
              },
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
          assert(continuation);
          const observed = yield* materializeCommandTx(db, {
            ...originalInput,
            row: {
              ...continuation,
              id: 'cmd_game_observed',
              sourceIndex: x.aggregateIndex,
              operationIndex: frozen.operationIndex,
              aggregateName: 'game',
              aggregateId: key.aggregateId,
              aggregateVersion: 2,
              aggregateIndex: 4,
              origin: 'continuation',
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
            origin: 'session',
            actorName: 'human',
            actorAccess: { _tag: 'Authorized', access: {} },
            actorVersion: 3,
            claims: {
              aggregateId: key.aggregateId,
              identity: { userId: 'player' },
              identityBindings: {},
              projection: {},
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
            assert(continuation);
            const observed = yield* materializeCommandTx(db, {
              ...originalInput,
              row: {
                ...continuation,
                id: `cmd_game_observed_${aggregateIndex}`,
                sourceIndex: moved.aggregateIndex,
                operationIndex: external.operationIndex,
                aggregateName: 'game',
                aggregateVersion: 3,
                aggregateId: key.aggregateId,
                aggregateIndex: ++aggregateIndex,
                origin: 'continuation',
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
          const refused = yield* materializeCommandTx(db, {
            ...originalInput,
            row: {
              ...create,
              id: 'cmd_refuse_other_game',
              aggregateIndex: ++aggregateIndex,
              pushIndex: ++pushIndex,
              sessionIndex: pushIndex,
              commandName: 'savePosition',
              contractVersion: 2,
              payload: JSON.stringify({
                gameId: 'gam_other',
                positionId: 'pos_other_game',
              }),
            },
          });
          expect(refused?.outcome).toMatchObject({
            _tag: 'Failure',
            failure: { code: 'game-unavailable' },
          });
          expect(refused?.operations).toEqual([]);
          expect(db.select().from(positions).all()).toEqual(beforeRefusals);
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
  origin: 'session',
  actorName: 'viewer',
  actorVersion: 1,
  claims: {
    aggregateId: 'acc_replay',
    identity: { userId: 'one' },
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
function accountRepo(aggregateVersion: number, key = accountKey) {
  const name = Effect.runSync(
    aggregateVersionRepoNameUtils.makeName({ ...key, aggregateVersion }),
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

async function openAggregateReservations(key = accountKey) {
  await Effect.runPromise(
    readRpcEnvelope(await env.SYSTEM_REPO.getByName('system').initialize()),
  );
  return {
    source: Effect.runSync(AggregateChain.getRepo({ key })),
    repo: accountRepo(2, key),
  };
}

async function observeBooker(
  aggregateId: string,
  nodeId: string,
  aggregateVersion = 2,
) {
  const key = { ...bookerKey, aggregateId, aggregateVersion };
  const claims = { ...booker.claims, aggregateId };
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const registration = await chain.registerNode({
    nodeId,
    aggregateVersion,
    actorName: booker.actorName,
    actorVersion: booker.actorVersion,
    sessionName: booker.sessionName,
    claims,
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
  const response = await Effect.runPromise(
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
        nodeId,
        claims,
        aggregateSessionLock: lock,
      },
    }),
  );
  const socket = response.webSocket;
  if (!socket) expect.fail('Expected Aggregate Session upgrade');
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
    { onExcessProperty: 'error' },
  );
  const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
  socket.addEventListener('message', event => {
    frames.push(decode(event.data));
  });
  socket.accept();
  try {
    await vi.waitUntil(
      () => frames.some(frame => frame.type === 'ready'),
      8000,
    );
    socket.send(
      JSON.stringify({
        type: 'resume',
        nodeId,
      }),
    );
    socket.send(
      JSON.stringify({
        type: 'readResourceChanges',
        request: { afterIndex: null },
      }),
    );
    const { page } = await vi.waitUntil(
      () => frames.find(frame => frame.type === 'resourcePage'),
      8000,
    );
    assert(page.checkpoint && page.view);
    socket.send(
      JSON.stringify({
        type: 'follow',
        checkpoint: page.checkpoint,
        view: page.view,
        outcomeIndex: 0,
      }),
    );
    await vi.waitUntil(
      () => frames.some(frame => frame.type === 'following'),
      8000,
    );
  } catch (error) {
    socket.close(1000);
    throw error;
  }
  return {
    get patches() {
      return frames.filter(frame => frame.type === 'livePatch');
    },
    get resolutions() {
      return frames.flatMap(frame =>
        frame.type === 'livePatch' ? frame.resolutions : [],
      );
    },
    [Symbol.dispose]: () => socket.close(1000),
  };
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
// The owner Repo, Actor projection and Actor history are separate Durable Objects.
// A new address keeps each scenario independent of recovery from the previous test.
async function openBookerScenario() {
  const aggregateId = `acc_booker_${crypto.randomUUID()}`;
  const key = { ...accountKey, aggregateId };
  return {
    ...(await openAggregateReservations(key)),
    key,
    input: {
      ...reserveInput,
      aggregateId,
      claims: { ...reserveInput.claims, aggregateId },
    },
    observe: (nodeId: string, aggregateVersion?: number) =>
      observeBooker(aggregateId, nodeId, aggregateVersion),
  };
}
const firstSlot = JSON.stringify({ reservationId: 'rsv_a', expiresAt: 7 });
const sameSlot = JSON.stringify({ reservationId: 'rsv_b', expiresAt: 7 });

testAccountV2.each([
  ['missing authorization decision', {}],
  [
    'contradictory scheduled provenance',
    { schedule: { key: 'scheduler', sourceIndex: 1 } },
  ],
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
    const { source, repo, input, observe } = await openBookerScenario();
    using _session = await observe(booker.nodeId);
    const admission = await source.admitFromAggregateNode({
      commands: [{ ...input, payload: firstSlot }],
    });
    expect(admission.result._tag).toBe('Success');
    const position = { aggregateIndex: 1 };
    const original = await Effect.runPromise(
      readRpcEnvelope(await source.executeCommand(position)),
    );
    assert(original.origin === 'session');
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
          field === 'contradictory scheduled provenance'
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
    const { source, repo, input, observe, key } = await openBookerScenario();
    using first = await observe(booker.nodeId);
    using second = await observe('node_peer');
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
    const firstRequest = { ...input, payload: firstSlot };
    const secondRequest = {
      ...input,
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
    assert(winner.origin === 'session' && loser.origin === 'session');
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
      getAggregateVersionRepo({ key: { ...key, aggregateVersion: 1 } }),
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
          ...input,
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
      await expect
        .poll(() => session.patches.at(-1)?.through.aggregateIndex)
        .toBe(3);
    }
    expect(
      losingSession.resolutions.filter(row => row.id === loser.id),
    ).toMatchObject([
      {
        pushIndex: 1,
        outcome: { _tag: 'Failure', failure: conflict },
      },
    ]);
    expect(winningSession.resolutions.some(row => row.id === loser.id)).toBe(
      false,
    );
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
    const { source, repo, input, observe } = await openBookerScenario();
    using origin = await observe(booker.nodeId, 1);
    using receiving = await observe('node_receiving');
    // 1 — V1 allows both reservations.
    const command = { ...input, aggregateVersion: 1 };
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
    assert(original?.origin === 'session' && original.outcome);
    expect(original.outcome._tag).toBe('Success');

    // 2 — V2 applies its own unique key when catching up.
    expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
    const evaluated = await Effect.runPromise(
      readRpcEnvelope(await repo.readEvaluatedCommand(position)),
    );
    expect(evaluated).toMatchObject({
      id: original.id,
      operations: [],
      outcome: {
        finalizedAt: original.outcome.finalizedAt,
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
    for (const session of [origin, receiving]) {
      await expect
        .poll(() => session.patches.at(-1)?.through.aggregateIndex)
        .toBe(2);
    }
    expect(origin.resolutions).toMatchObject([
      { pushIndex: 1, outcome: { _tag: 'Success' } },
      { id: original.id, pushIndex: 2, outcome: { _tag: 'Success' } },
    ]);
    expect(receiving.resolutions).toEqual([]);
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
        actorAccess: { _tag: 'Authorized', access: {} },
      } as const;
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
      origin: 'direct',
    },
  },
  {
    name: 'Actor grant withdrawn and support ended in the same release',
    source: {
      ...viewer,
      actorAccess: { _tag: 'Authorized', access: {} },
      commandName: 'afterRefusal',
    },
  },
  {
    name: 'unsupported lineage',
    source: {
      origin: 'direct',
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
            origin: 'direct',
            id: 'cmd_next',
            aggregateIndex: 2,
            commandName: 'adaptPayload',
            payload: '{"value":0}',
          },
        }).pipe(Effect.provideService(System, localSystem)),
      );
      expect(next?.outcome._tag).toBe('Success');
      expect(replayProgram).toHaveBeenCalledOnce();
      const observations = aggregateRelease.models.replayProbe.drizzleSchema;
      expect(db.select().from(observations).all()).toMatchObject([
        { id: 'rpl_adapt-payload', observation: '0' },
      ]);
      expect(readMaterialization(instance).head).toMatchObject([
        { aggregateIndex: 2 },
      ]);
    });
  },
);

const systemInput = {
  origin: 'direct',
} as const;
const viewerWithAccess = {
  ...viewer,
  actorAccess: { _tag: 'Authorized', access: {} },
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
  [
    'unexposed contract',
    viewerWithAccess,
    'actor-contract-lineage-unsupported',
  ],
  [
    'malformed claims',
    {
      ...viewerWithAccess,
      commandName: 'afterRefusal',
      claims: { ...viewer.claims, identity: { userId: 42 } },
    },
    'command-claims-unsupported',
  ],
  [
    'foreign claims',
    {
      ...viewerWithAccess,
      commandName: 'afterRefusal',
      claims: { ...viewer.claims, aggregateId: 'acc_other' },
    },
    'aggregate-command-scope-mismatch',
  ],
  [
    'actor version',
    { ...viewerWithAccess, actorVersion: 99 },
    'actor-version-unsupported',
  ],
  [
    'actor name',
    { ...viewerWithAccess, actorName: 'absent' },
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
  'holds Aggregate release work from an undelivered assignment through the private continuation outcome',
  async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');

    const aggregateId = 'acc_probe';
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
    const enqueue = AggregateVersionRepo.prototype.enqueueInvocation;
    using enqueues = vi
      .spyOn(AggregateVersionRepo.prototype, 'enqueueInvocation')
      .mockImplementation(
        async function (this: AggregateVersionRepo, assignment) {
          await initialEnqueue.promise;
          return enqueue.call(this, assignment);
        },
      );
    const evaluateChild = Promise.withResolvers<void>();
    const finalize = aggregateFinalization.finalizeCommandRows;
    using _finalization = vi
      .spyOn(aggregateFinalization, 'finalizeCommandRows')
      .mockImplementation(props =>
        props.rows[0]?.commandName === 'recordAggregateProbe'
          ? Effect.promise(() => evaluateChild.promise).pipe(
              Effect.andThen(finalize(props)),
            )
          : finalize(props),
      );

    try {
      const admitted = await chain.admitDirectCommand({
        command: {
          origin: 'direct',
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
      await expect
        .poll(
          async () =>
            (await chain.getAggregateCommand({ aggregateIndex: 2 })).result,
          recovery,
        )
        .toMatchObject({
          success: {
            sourceIndex: first.parentAggregateIndex,
            operationIndex: first.operationIndex,
            commandName: 'recordAggregateProbe',
            outcome: { _tag: 'Success' },
          },
        });
      await expect
        .poll(retire, recovery)
        .toEqual({ status: 'retired', release });
      expect(enqueues.mock.calls).toHaveLength(1);
      expect(
        (await chain.getAggregateCommand({ aggregateIndex: 3 })).result,
      ).toEqual({
        _tag: 'Success',
        success: null,
      });
    } finally {
      initialEnqueue.resolve();
      evaluateChild.resolve();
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

testAccountV2(
  'replays a provider failure after V2 replaces the operation and rejects a direct continuation call',
  async () => {
    const { source, repo } = await openAggregateReservations();
    const command = {
      ...systemInput,
      ...release,
      aggregateId: accountKey.aggregateId,
      commandName: 'requestProbe',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_unavailable' }),
    };
    const parent = await source.executeDirectCommand({ command });
    expect(parent.result).toMatchObject({ success: { _tag: 'Success' } });
    const original = await Effect.runPromise(
      readRpcEnvelope(await source.executeCommand({ aggregateIndex: 2 })),
    );
    expect(original).toMatchObject({
      origin: 'continuation',
      commandName: 'recordAggregateProbe',
      aggregateIndex: 2,
      outcome: success,
    });
    const parentCommand = await Effect.runPromise(
      readRpcEnvelope(await source.executeCommand({ aggregateIndex: 1 })),
    );
    expect(original).toMatchObject({
      sourceIndex: parentCommand.aggregateIndex,
      operationIndex: 0,
    });
    expect(original.id).not.toBe(parentCommand.id);
    expect(original).not.toHaveProperty('parentCommandId');
    expect(original).not.toHaveProperty('claims');
    expect(original).not.toHaveProperty('actorAccess');
    expect(readFrozenInput(original.payload)).toEqual({
      payload: { reservationId: 'rsv_unavailable' },
      outcome: {
        _tag: 'Failure',
        failure: {
          _tag: 'ExternalRequestFailure',
          code: 'external-request-failed',
          message: 'External request ended without a usable response',
        },
        recordedAt: expect.any(Date),
      },
    });
    expect(accountV2.external.probeAggregateReservationWork.version).toBe(2);
    expect(accountV2.contracts).not.toHaveProperty('requestProbe');
    expect(accountV2.contracts).not.toHaveProperty('recordAggregateProbe');
    expect((await repo.catchupCommands(2)).result._tag).toBe('Success');
    expect(
      (await repo.readEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toMatchObject({
      success: {
        id: parentCommand.id,
        outcome: parentCommand.outcome,
        operations: [],
      },
    });
    expect(
      (await repo.readEvaluatedCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({
      success: {
        id: original.id,
        payload: original.payload,
        outcome: original.outcome,
        operations: [{ operationName: 'create', modelName: 'probe' }],
      },
    });
    expect(await readRows(repo, 'probe')).toMatchObject([
      { id: 'prb_rsv_unavailable', observation: 'external-request-failed' },
    ]);
    expect(await readAggregateExternalAttempts()).toEqual([
      {
        aggregateId: accountKey.aggregateId,
        payload: { reservationId: 'rsv_unavailable' },
      },
    ]);

    assert(original.origin === 'continuation' && original.payload !== null);
    const forged = await source.admitDirectCommand({
      command: {
        ...command,
        commandName: original.commandName,
        payload: original.payload,
      },
    });
    expect(forged.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'command-admission-grant-invalid' },
    });
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 3 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
  },
);

testAccountV2.each(['guard', 'program'] as const)(
  'retains an evaluated Aggregate %s refusal and advances replay',
  async phase => {
    const repo = await openAccountRepo(2);
    const command = {
      ...replayInput,
      origin: 'direct',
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
    expect(state.outbox.map(decodeCommandOutcomeColumns)).toEqual([
      result?.outcome,
    ]);
  },
);

for (const [name, adapter, code] of [
  ['missing', {}, 'contract-payload-adapter-missing'],
  [
    'failed',
    {
      down: () => {
        throw new Error('contract down adapter failure');
      },
    },
    'contract-payload-adapter-failed',
  ],
  [
    'invalid',
    { down: () => ({ value: 1.5 }) },
    'contract-payload-adapter-output-invalid',
  ],
  [
    'async',
    { down: () => Promise.resolve({ value: 0 }) },
    'contract-payload-adapter-output-invalid',
  ],
  [
    'refused',
    {
      down: () => AdapterRefused,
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
        vi.spyOn(payloadAdapter, 'down').mockImplementation(
          // @ts-expect-error Exercise an untyped callback returning a Promise.
          adapter.down,
        );
      }
      const row = {
        ...replayInput,
        aggregateId: 'acc_adapter',
        commandName: name === 'missing' ? 'refuseReplay' : 'adaptPayload',
        contractVersion: 2,
        payload:
          name === 'missing'
            ? '{"phase":"program","note":null}'
            : '{"value":0}',
        origin: 'direct',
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
        if (mode === 'original') {
          expect(exit).toMatchObject({
            _tag: 'Failure',
            cause: {
              reasons: [
                {
                  _tag: 'Fail',
                  error: { code: 'actor-contract-lineage-unsupported' },
                },
              ],
            },
          });
          expect(readMaterialization(instance)).toEqual({
            head: [],
            outbox: [],
          });
          return;
        }
        if (name === 'refused') {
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
                aggregateVersion: 1,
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
        expect(exit.cause.reasons).toMatchObject([
          { _tag: 'Fail', error: { code } },
        ]);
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
        failure: { code: 'operation-row-not-found' },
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
          origin: 'direct',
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
      expect(parent.success.outcome._tag).toBe('Success');
      expect(call.result).toEqual({
        _tag: 'Success',
        success: parent.success.outcome,
      });
      const reply = (await chain.getAggregateCommand({ aggregateIndex: 2 }))
        .result;
      assert(reply._tag === 'Success' && reply.success);
      expect(reply.success).toMatchObject({
        sourceIndex: parent.success.aggregateIndex,
        operationIndex: operation.operationIndex,
        aggregateId,
        aggregateVersion: 1,
        commandName: 'recordAggregateProbe',
        outcome: childResult,
      });
      expect(reply.success.id).not.toBe(parent.success.id);
      expect(readFrozenInput(reply.success.payload)).toEqual({
        payload: { reservationId },
        outcome: {
          _tag: 'Success',
          success: null,
          recordedAt: expect.any(Date),
        },
      });
      expect(
        (await chain.executeCommand({ aggregateIndex: 1 })).result,
      ).toEqual(parent);
      expect(await readRows(repo, 'probe')).toMatchObject(
        childResult._tag === 'Success'
          ? [{ id: `prb_${reservationId}`, observation: 'completed' }]
          : [],
      );
      const position = {
        parentCommandId: parent.success.id,
        operationIndex: operation.operationIndex,
      };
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
              origin: 'direct',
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
      success: { sourceIndex: 1, operationIndex: position.operationIndex },
    });
    expect(
      (await source.getAggregateCommand({ aggregateIndex: 3 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
  });

  describe('private external continuation delivery', () => {
    const parent = {
      origin: 'direct',
      ...release,
      aggregateId: 'acc_external',
      commandName: 'requestProbe',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_refused' }),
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
      ['changed frozen input', { payload: '{}' }, {}, assignmentMismatch],
      [
        'unexpected input',
        {},
        { unexpected: true },
        'external-continuation-invalid',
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

    it('redelivers a published continuation at its original Aggregate index after retirement', async () => {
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
        child?.origin === 'continuation' &&
          !('declaration' in child) &&
          child.payload !== null,
      );
      const {
        id: _id,
        sourceIndex,
        operationIndex,
        aggregateIndex,
        outcome,
        ...command
      } = child;
      expect(command.commandName).toBe('recordAggregateProbe');
      expect(readFrozenInput(command.payload)).toEqual({
        payload: { reservationId: 'rsv_refused' },
        outcome: {
          _tag: 'Success',
          success: null,
          recordedAt: expect.any(Date),
        },
      });
      expect(outcome).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'operation-row-not-found' },
      });
      const admittedParent = await Effect.runPromise(
        readRpcEnvelope(
          await source.getAggregateCommand({ aggregateIndex: sourceIndex }),
        ),
      );
      assert(admittedParent);
      const submission = {
        parentCommandId: admittedParent.id,
        operationIndex,
        parentAggregateIndex: sourceIndex,
        command,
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
          command: {
            ...command,
            payload: command.payload.replace('rsv_refused', 'rsv_other'),
          },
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
              ...operationPosition(submission),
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
        const competing = {
          ...submission,
          command: {
            ...submission.command,
            payload: submission.command.payload.replace(
              'rsv_refused',
              'rsv_other',
            ),
          },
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
        const { command } = submission;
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
            sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF disposition ON commands WHEN OLD.aggregateIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`,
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
          {
            ...submission,
            command: {
              ...command,
              payload: command.payload.replace('rsv_refused', 'rsv_other'),
            },
          },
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
              failure: { code: 'operation-row-not-found' },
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
        assert(admitted.origin === 'session');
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
  aggregates: {
    team: { releases: { 1: teamV1, 2: teamV2, 3: teamV3, 4: teamV4 } },
  },
});
const message = {
  ...replayInput,
  aggregateName: 'team',
  commandName: 'sendMessage',
  origin: 'direct',
  actorName: 'member',
  actorVersion: 1,
  claims: { identity: { accountId: 'alice' } },
  actorAccess: {
    _tag: 'Authorized',
    access: { permission: 'writer', note: null },
  },
  payload: JSON.stringify({ sender: 'Support' }),
} as const;

testAccountV2.each([
  { row: message, sender: 'alice', display: 'Support', submittedBy: 'alice' },
  {
    row: {
      ...replayInput,
      ...systemInput,
      aggregateName: 'team',
      commandName: 'sendMessage',
      payload: '{"sender":"Red"}',
    },
    sender: 'Red',
    display: 'Red',
    submittedBy: null,
  },
])(
  'replays Team messages with the original sender $sender',
  async ({ row, sender, display, submittedBy }) => {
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
        operations: [
          { resourceId: `rpl_message_${sender}`, body: expect.any(String) },
        ],
      });
      const operation = evaluated?.operations[0];
      if (operation?.operationName !== 'create' || !('body' in operation)) {
        throw new Error('Expected replay to record a message');
      }
      expect(JSON.parse(operation.body)).toEqual({
        attributes: {
          observation: JSON.stringify({ sender: display, submittedBy }),
        },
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
      claims: {
        ...message.claims,
        identity: { accountId: 'Legacy-alice' },
      },
      payload: '{"sender":"disagree"}',
    },
    code: 'command-payload-identity-mismatch',
  },
  {
    name: 'missing original decision',
    row: {
      ...replayInput,
      aggregateName: 'team',
      commandName: message.commandName,
      origin: message.origin,
      actorName: message.actorName,
      actorVersion: message.actorVersion,
      claims: message.claims,
      payload: message.payload,
    },
    code: 'session-access-unavailable',
  },
  {
    name: 'malformed original access',
    row: {
      ...message,
      actorAccess: {
        _tag: 'Authorized' as const,
        access: { permission: false, note: null },
      },
    },
    code: 'actor-facts-invalid',
  },
  {
    name: 'denial with a successful original outcome',
    row: {
      ...message,
      actorAccess: { _tag: 'ActorAccessDenied' as const },
    },
    code: 'aggregate-admitted-input-invalid',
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
      payload:
        '{"organizationId":"staff","sender":"alice","senderUserId":"alice","submittedBy":"alice"}',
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
  },
  actorAccess: {
    _tag: 'Authorized',
    access: { role: 'writer', note: null, department: null },
  },
  payload:
    '{"organizationId":"staff","sender":"alice","senderUserId":"alice","submittedBy":"alice"}',
} as const;

testAccountV2.each(['local', 'pinned'] as const)(
  'upgrades Aggregate identity before downgrading the payload (%s)',
  async mode => {
    const prepared =
      mode === 'pinned'
        ? await Effect.runPromise(
            prepareAggregateReplayInputForRelease({
              command: latestMessage,
              release: teamV4,
              prepare: identity =>
                Effect.suspend(() =>
                  prepareAggregateReplaySource(teamV2, {
                    command: latestMessage,
                    receivingContractVersion: 1,
                    receivingActorVersion: 4,
                    ...(identity === undefined
                      ? {}
                      : { receivingIdentity: identity }),
                  }),
                ),
            }),
          )
        : undefined;
    if (prepared) {
      expect(prepared.prepared._tag).toBe('Prepared');
      expect(prepared.receivingFacts?.identity).toEqual({
        accountId: 'alice',
        userId: 'alice',
        organizationId: 'staff',
      });
    }
    await runInDurableObject(await openAccountRepo(2), async instance => {
      const evaluated = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: { ...instance.key, aggregateName: 'team', aggregateVersion: 4 },
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: latestMessage,
          aggregateRelease: teamV4,
          mode: 'replay',
          retainedCommand: null,
          preparedReplayPayload: prepared?.prepared,
          preparedReceivingFacts: prepared?.receivingFacts,
        }).pipe(Effect.provideService(System, teamSystem)),
      );
      expect(evaluated).toMatchObject({
        ...latestMessage,
        outcome: { _tag: 'Success', success: 'alice' },
        operations: [
          { resourceId: 'rpl_message_alice', operationName: 'create' },
        ],
      });
      expect(authenticate).not.toHaveBeenCalled();
      expect(authorize).not.toHaveBeenCalled();
    });
  },
);

testAccountV1.each([
  {
    userId: 'alice',
    result: { _tag: 'Success', success: 'alice' },
    operations: [
      {
        modelName: 'replayProbe',
        operationName: 'create',
        resourceId: 'rpl_message_alice',
      },
    ],
  },
  {
    userId: 'unrecorded',
    result: {
      _tag: 'Failure',
      failure: { code: 'aggregate-contract-unsupported' },
    },
    operations: [],
  },
])(
  'adapts Team facts and payload down in the V2 source release ($userId)',
  async ({ userId, result, operations }) => {
    const row = {
      ...latestMessage,
      claims: { identity: { userId, organizationId: 'staff' } },
      payload: JSON.stringify({
        organizationId: 'staff',
        sender: 'alice',
        senderUserId: userId,
        submittedBy: userId,
      }),
    };
    const prepared = prepareAggregateReplaySource(teamV2, {
      command: row,
      receivingContractVersion: 1,
      receivingActorVersion: 1,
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
        operations,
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
        payload:
          '{"organizationId":"staff","sender":"alice","senderUserId":"mallory","submittedBy":"alice"}',
      },
      receivingContractVersion: 1,
      receivingActorVersion: 1,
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
  {
    accountId: 'legacy-alice',
    consumer: 'protected organization binding',
    permission: 'writer',
  },
  {
    accountId: 'alice',
    permission: 'reader',
    consumer: 'guard access',
  },
])(
  'advances Team replay without operations for an unrecorded $consumer',
  async ({ accountId, permission }) => {
    const row = {
      ...message,
      claims: { identity: { accountId } },
      actorAccess: {
        _tag: 'Authorized' as const,
        access: { permission, note: null },
      },
    };
    await runInDurableObject(await openAccountRepo(2), async instance => {
      const replay = {
        key: { ...instance.key, aggregateName: 'team' },
        commitWithRecovery: instance.repoAlarms.commitWithRecovery,
        aggregateRelease: teamV2,
        mode: 'replay',
        retainedCommand: null,
      } as const;
      const evaluated = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, { ...replay, row }).pipe(
          Effect.provideService(System, teamSystem),
        ),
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
      const next = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          ...replay,
          row: { ...message, aggregateIndex: 2, id: 'cmd_after_unrecorded' },
        }).pipe(Effect.provideService(System, teamSystem)),
      );
      expect(next).toMatchObject({
        aggregateIndex: 2,
        outcome: { _tag: 'Success', success: 'alice' },
        operations: [
          { operationName: 'create', resourceId: 'rpl_message_alice' },
        ],
      });
      expect(readMaterialization(instance).head).toMatchObject([
        { aggregateIndex: 2 },
      ]);
    });
  },
);

testAccountV2(
  'replays Team across two historical Actor access conversions',
  async () => {
    await runInDurableObject(await openAccountRepo(2), async instance => {
      const evaluated = await config.managedRuntime.runPromise(
        materializeCommandTx(instance.db, {
          key: { ...instance.key, aggregateName: 'team', aggregateVersion: 3 },
          commitWithRecovery: instance.repoAlarms.commitWithRecovery,
          row: message,
          aggregateRelease: teamV3,
          mode: 'replay',
          retainedCommand: null,
        }).pipe(Effect.provideService(System, teamSystem)),
      );
      expect(evaluated).toMatchObject({
        ...message,
        outcome: { _tag: 'Success', success: 'alice' },
        operations: [
          { operationName: 'create', resourceId: 'rpl_message_alice' },
        ],
      });
      expect(authenticate).not.toHaveBeenCalled();
      expect(authorize).not.toHaveBeenCalled();
    });
  },
);
