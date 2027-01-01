import { serializeAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import {
  captureProjectionSource,
  makeQueryDbVersion,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { IRepoRegistration } from '@zerospin/core/system/types';
import { encodeError, makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch } from '@zerospin/logger';
import {
  AggregateVersionRepo,
  ServiceVersionRepo,
} from '@zerospin/owner-release-worker/VersionRepos';
import { encodeShape, primitives } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { DurableObject, env, exports, withEnv } from 'cloudflare:workers';
import { getTableName, sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import { afterEach, expect, vi } from 'vitest';

import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.ts';
import { AggregateActorChain } from '../../src/AggregateActorChain/AggregateActorChain.ts';
import { AggregateActorVersionRepo } from '../../src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { AggregateVersionArchive } from '../../src/AggregateVersionArchive/AggregateVersionArchive.ts';
import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import type { IHostedCatalogCommit } from '../../src/hostedDeploymentAttempt.ts';
import {
  initializeMigratableSchema,
  preflightRepoStorage,
} from '../../src/makeMigratableDORepo/initializeMigratableSchema.ts';
import { makeMigratableDORepo } from '../../src/makeMigratableDORepo/makeMigratableDORepo.ts';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { serviceActorChainNameUtils } from '../../src/ServiceActorChain/serviceActorChainName.ts';
import { serviceActorArchiveNameUtils } from '../../src/ServiceActorExposedArchive/serviceActorArchive.ts';
import { ServiceActorExposedArchive } from '../../src/ServiceActorExposedArchive/ServiceActorExposedArchive.ts';
import { serviceAgentRepoDbConfig } from '../../src/ServiceAgentRepo/serviceAgentRepoDbConfig.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { serviceVersionRepoDbConfig } from '../../src/ServiceVersionRepo/serviceVersionRepoDbConfig.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { SystemApi } from '../../src/SystemApi/SystemApi.ts';
import {
  commitHostedCatalog,
  prepareHostedCatalog,
} from '../../src/SystemRepo/hostedCatalog.ts';
import {
  decodeHostedDeployment,
  hostedDeployment,
  recoverableOwnerInitialization,
} from '../../src/SystemRepo/hostedDeployment/hostedDeployment.ts';
import {
  AGGREGATE_BRANCH_STORAGE_KEY,
  SERVICE_BRANCH_STORAGE_KEY,
} from '../../src/SystemRepo/preflightAcceptedSystemSpec.ts';
import { makePinnedReads } from '../../src/SystemRepo/releaseUse/makePinnedReads.ts';
import { registeredReleaseUses } from '../../src/SystemRepo/releaseUse/releaseUse.ts';
import { consumeSessionWebSocketTicket } from '../../src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts';
import type { ISessionAdmission } from '../../src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts';
import {
  ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY,
  ORDINARY_CONTINUATION_STORAGE_KEY,
  SYSTEM_WORKER_STORAGE_LAYOUT_KEY,
  SystemRepo,
  USER_BOUND_ACTOR_STORAGE_KEY,
} from '../../src/SystemRepo/SystemRepo.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
} from '../../src/SystemRepo/systemRepoDbConfig.ts';
import { aggregateExpiryV2 } from '../agent-node-aggregate/aggregateExpiryV2.ts';
import { memberAccountV1 } from '../chain-command-delivery/memberAccountV1.ts';
import { memberAccountV2 } from '../chain-command-delivery/memberAccountV2.ts';
import { directory } from '../declarations/aggregates/directoryV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';
import { reservations as readerReservationsV1 } from '../service-materialization/reservationsV1.ts';
import { reservationsV2 as readerReservationsV2 } from '../service-materialization/reservationsV2.ts';
import { system as chatroom } from '../team-chatroom-http/system.ts';
import { testIn } from '../workerdProject.ts';

import { readRepoStorage } from './readRepoStorage.ts';
import config, { system } from './system.ts';
import { unpinnedAccountV1 } from './unpinnedAccountV1.ts';
import { unpinnedAccountV2 } from './unpinnedAccountV2.ts';
import { unpinnedReservationsV1 } from './unpinnedReservationsV1.ts';
import { unpinnedReservationsV2 } from './unpinnedReservationsV2.ts';

const systemId = getInstanceSystemId();
const catalogSpec = makeSystemSpec({ system });
const emptySpec = makeSystemSpec({
  system: makeSystem({ name: system.name, aggregates: {} }),
});
const it = testIn('repo-lifecycle');
const aggregateTest = testIn('repo-lifecycle-aggregate');
const serviceTest = testIn('repo-lifecycle-service');

const credential = 'hosted-test-issuer';
const ownerRelease = { serviceName: 'agent-reservations', serviceVersion: 1 };
const agentRelease = {
  ...ownerRelease,
  agentName: 'service-expiry',
  agentVersion: 1,
};
const ownerScope = {
  release: ownerRelease,
  buildSha256: '1'.repeat(64),
  installationId: '11111111-1111-4111-8111-111111111111',
};
const scope = {
  release: agentRelease,
  buildSha256: '2'.repeat(64),
  installationId: '22222222-2222-4222-8222-222222222222',
};
const ownerPin = {
  ...ownerScope,
  versionId: 'owner-v1',
  namespaceIds: { Repo: 'original-owner' },
};
const agentPin = {
  ...scope,
  versionId: 'agent-v1',
  namespaceIds: { Repo: 'original-agent' },
};
const hostedSpec = makeSystemSpec({
  system: makeSystem({
    name: 'shopping',
    aggregates: {},
    services: { 'agent-reservations': system.services['agent-reservations'] },
  }),
});
const withoutAgent = makeSystemSpec({
  system: makeSystem({
    name: 'shopping',
    aggregates: {},
    services: {
      'agent-reservations': { releases: { 1: agentReservationsV1 } },
    },
  }),
});
const missingSpec = {
  _tag: 'Failure',
  failure: { code: 'system-spec-not-accepted' },
};
const invalidUse = {
  _tag: 'Failure',
  failure: { code: 'release-use-registration-invalid' },
};
function newAttempt(acceptanceOrder: number) {
  return { attemptId: crypto.randomUUID(), acceptanceOrder };
}
const registration: IRepoRegistration = {
  repoType: 'ServiceAgentRepo',
  repoName: `sanr_${systemId}/agent-reservations/service-expiry`,
  tableNames: Object.values(serviceAgentRepoDbConfig.schema).map(getTableName),
};
const hostedVersion = agentPin.versionId;
const hostedOwner = {
  credential,
  scope: ownerScope,
  versionId: ownerPin.versionId,
};
const hostedReadOwner = {
  repoType: 'ServiceVersionRepo',
  repoName: `svr_${systemId}/agent-reservations/1`,
  release: ownerRelease,
  durableObjectId: 'owner-repo-id',
} as const;
function inHostedCatalog(
  run: (repo: SystemRepo, kv: SyncKvStorage) => Promise<void>,
) {
  return runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (instance, state) => {
      await instance.awaitStartup();
      const { db } = instance;
      const { kv } = state.storage;
      const repo = new SystemRepo(state, {
        ...env,
        ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential,
      });
      const active = await config.managedRuntime.runPromise(
        prepareHostedCatalog({
          db,
          kv,
          systemId,
          spec: hostedSpec,
          pins: [ownerPin, agentPin],
        }),
      );
      db.transaction(tx =>
        commitHostedCatalog(tx, kv, active, {
          ...newAttempt(1),
          catalogOrder: 1,
        }),
      );
      await run(repo, kv);
    },
  );
}

it.each([
  ['issuer', { credential: 'other' }],
  ['version', { versionId: 'other' }],
  [
    'installation',
    { scope: { ...ownerScope, installationId: scope.installationId } },
  ],
  ['build', { scope: { ...ownerScope, buildSha256: scope.buildSha256 } }],
  [
    'release',
    {
      scope: { ...ownerScope, release: { ...ownerRelease, serviceVersion: 2 } },
    },
  ],
] as const)(
  'protects hosted read registrations against the wrong %s',
  async (_, change) => {
    await inHostedCatalog(async (repo, kv) => {
      const hosted = hostedOwner;
      const wrong = { ...hosted, ...change };
      const read = { ...hostedReadOwner, registrationId: crypto.randomUUID() };
      const uses = () => Array.from(kv.list({ prefix: 'releaseUse/' }));
      expect((await repo.registerReleaseUse(read, wrong)).result).toMatchObject(
        invalidUse,
      );
      expect(uses()).toEqual([]);
      expect((await repo.registerReleaseUse(read, hosted)).result._tag).toBe(
        'Success',
      );
      const before = uses();
      expect(before).toHaveLength(1);
      expect((await repo.releaseReleaseUse(read, wrong)).result).toMatchObject(
        invalidUse,
      );
      expect(uses()).toEqual(before);
      expect((await repo.releaseReleaseUse(read, hosted)).result._tag).toBe(
        'Success',
      );
      expect(uses()).toEqual([]);
    });
  },
);

it('requires the hosted issuer before looking up a declaration or registering a Repo', () =>
  inHostedCatalog(async repo => {
    const error = 'Unrecognized hosted registration issuer';
    await expect(
      repo.registerHostedRepo('wrong', scope, registration, 'agent-v1'),
    ).rejects.toThrow(error);
    await expect(
      repo.getHostedSystemSpec('wrong', scope, 'agent-v1'),
    ).rejects.toThrow(error);
    expect(
      (await repo.getHostedSystemSpec(credential, scope, hostedVersion)).result,
    ).toEqual({
      _tag: 'Success',
      success: hostedSpec,
    });
    await expect(
      repo.hostedDeployment('wrong', { action: 'read' }),
    ).rejects.toThrow('hosted-deployment-unauthorized');
    expect(repo.db.select().from(repo.schema.repos).all()).toEqual([]);
  }));

const malformed = { _tag: 'Failure', failure: { code: 'system-spec-invalid' } };
const pendingAgent = {
  _tag: 'Failure',
  failure: { code: 'agent-node-deployment-pending' },
};
const wrongPin = [pendingAgent, missingSpec] as const;
const badRequest = [malformed, malformed] as const;
const otherRelease = { ...agentRelease, agentVersion: 2 };
it.each([
  ['missing scope', null, hostedVersion, badRequest],
  [
    'malformed installation',
    { ...scope, installationId: 'bad' },
    hostedVersion,
    badRequest,
  ],
  ['empty version', scope, '', badRequest],
  ['wrong version type', scope, 1, badRequest],
  ['stale version', scope, 'unknown', wrongPin],
  [
    'stale installation',
    { ...scope, installationId: ownerScope.installationId },
    hostedVersion,
    wrongPin,
  ],
  [
    'other build',
    { ...scope, buildSha256: ownerScope.buildSha256 },
    hostedVersion,
    wrongPin,
  ],
  [
    'other release',
    { ...scope, release: otherRelease },
    hostedVersion,
    wrongPin,
  ],
] as const)(
  'refuses hosted registration and disclosure for %s',
  (_, input, version, [denied, hidden]) =>
    inHostedCatalog(async repo => {
      const reply = await repo.registerHostedRepo(
        credential,
        input,
        registration,
        version,
      );
      expect(reply.result).toMatchObject(denied);
      expect(
        (await repo.getHostedSystemSpec(credential, input, version)).result,
      ).toMatchObject(hidden);
      const rows = () => repo.db.select().from(repo.schema.repos).all();
      expect(rows()).toEqual([]);
      const active = await repo.registerHostedRepo(
        credential,
        scope,
        registration,
        hostedVersion,
      );
      expect(active.result._tag).toBe('Success');
      const before = rows();
      expect(before).toHaveLength(1);
      const overwrite = await repo.registerHostedRepo(
        credential,
        input,
        { ...registration, tableNames: [] },
        version,
      );
      expect(overwrite.result).toMatchObject(denied);
      expect(rows()).toEqual(before);
    }),
);

it.each([
  ['missing registration', null, malformed],
  ['invalid tables', { tableNames: [1] }, malformed],
  ['owner Repo', { repoType: 'ServiceVersionRepo' }, missingSpec],
  ['Aggregate Repo', { repoType: 'AggregateAgentRepo' }, missingSpec],
  [
    'other System',
    { repoName: 'sanr_sys_other/agent-reservations/service-expiry' },
    missingSpec,
  ],
  [
    'other Service',
    { repoName: `sanr_${systemId}/other/service-expiry` },
    missingSpec,
  ],
  [
    'other Agent',
    { repoName: `sanr_${systemId}/agent-reservations/other` },
    missingSpec,
  ],
] as const)('rejects a hosted Repo with %s', (_, change, refusal) =>
  inHostedCatalog(async repo => {
    const input = change && { ...registration, ...change };
    const reply = await repo.registerHostedRepo(
      credential,
      scope,
      input,
      hostedVersion,
    );
    expect(reply.result).toMatchObject(refusal);
    expect(repo.db.select().from(repo.schema.repos).all()).toEqual([]);
  }),
);

it('distinguishes unreachable Agent storage from a confirmed hosted layout refusal', () =>
  inHostedCatalog(async (repo, kv) => {
    const accepted = await repo.registerHostedRepo(
      credential,
      scope,
      registration,
      hostedVersion,
    );
    expect(accepted.result._tag).toBe('Success');
    kv.put('hosted-serving', {
      servingOrder: 1,
      catalogOrder: 1,
      specHash: hostedSpec.hash,
      servingAttemptId: crypto.randomUUID(),
      servingDeploymentId: crypto.randomUUID(),
    });
    const before = Array.from(kv.list());
    const preflightAgentStorage = vi
      .fn()
      .mockRejectedValueOnce(new Error('Agent unreachable'))
      .mockResolvedValue(
        await Effect.runPromise(
          makeWorkerRpcEnvelope(
            Effect.fail(
              makeZerospinError('migratable-do-repo-history-invalid'),
            ),
          ),
        ),
      );
    const routing = { ...env };
    Reflect.set(routing, 'ZEROSPIN_HOSTED_INSTANCE_ROUTING', {
      preflightAgentStorage,
    });
    const pins = [ownerPin, agentPin];
    const declaration = {
      spec: hostedSpec,
      modules: pins.map(({ release, buildSha256 }) => ({
        release,
        buildSha256,
      })),
    };
    const execute = (command: unknown) =>
      withEnv(routing, () => repo.hostedDeployment(credential, command));
    const inspect = { action: 'inspect', ...declaration };
    await expect(execute(inspect)).rejects.toThrow('Agent unreachable');
    const reason = 'Installed Repo storage requires a runtime upgrade.';
    expect(await execute(inspect)).toEqual({ status: 'incompatible', reason });
    const attempt = newAttempt(2);
    expect(
      await execute({
        action: 'begin',
        ...declaration,
        ...attempt,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
      }),
    ).toEqual({ status: 'incompatible', reason });
    expect(Array.from(kv.list())).toEqual(before);
    preflightAgentStorage.mockResolvedValueOnce({
      result: { _tag: 'Success', success: undefined },
      telemetry: emptyTelemetryBatch(),
    });
    expect(
      await execute({
        action: 'begin',
        ...declaration,
        ...attempt,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
      }),
    ).toEqual({ status: 'ready' });
    const failure = await execute({ action: 'commit', ...attempt, pins });
    expect(failure).toMatchObject({
      status: 'complete',
      outcome: 'failed',
      reason,
    });
    expect(await execute({ action: 'receipt', ...attempt })).toEqual(failure);
    expect(preflightAgentStorage).toHaveBeenCalledTimes(5);
  }));

/**
 * 1. Reopen the omitted Service with its original installation.
 * 2. Complete one read while the other holds that installation's grant.
 * 3. Verify the final failed read clears the grant.
 * 4. Only the original build and namespace can be reused.
 */
it('keeps omitted owners executable at their accepted addresses', async () => {
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (instance, state) => {
      await instance.awaitStartup();
      const { db } = instance;
      const { kv } = state.storage;
      const repo = new SystemRepo(state, {
        ...env,
        ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential,
      });
      const prepare = (spec: typeof withoutAgent, pins: (typeof ownerPin)[]) =>
        config.managedRuntime.runPromise(
          prepareHostedCatalog({ db, kv, systemId, spec, pins }),
        );
      // 1. Accept the Service, omit it, then register its original Repo.
      const first = await prepare(withoutAgent, [ownerPin]);
      db.transaction(tx =>
        commitHostedCatalog(tx, kv, first, {
          ...newAttempt(1),
          catalogOrder: 1,
        }),
      );
      const empty = makeSystemSpec({
        system: makeSystem({ name: 'shopping', aggregates: {} }),
      });
      const noOwners = await prepare(empty, []);
      db.transaction(tx =>
        commitHostedCatalog(tx, kv, noOwners, {
          ...newAttempt(2),
          catalogOrder: 2,
        }),
      );
      const { versionId } = ownerPin;
      const retained = await repo.getHostedSystemSpec(
        credential,
        ownerScope,
        versionId,
      );
      expect(retained.result).toEqual({
        _tag: 'Success',
        success: withoutAgent,
      });
      const owner = {
        repoType: 'ServiceVersionRepo',
        repoName: `svr_${systemId}/agent-reservations/1`,
        tableNames: Object.values(serviceVersionRepoDbConfig.schema).map(
          getTableName,
        ),
      };
      const admission = await repo.registerHostedRepo(
        credential,
        ownerScope,
        owner,
        versionId,
      );
      expect(admission.result._tag).toBe('Success');

      const installation: Pick<
        NonNullable<Cloudflare.Env['ZEROSPIN_HOSTED_REGISTRATION']>,
        'registerReleaseUse' | 'releaseReleaseUse'
      > = {
        registerReleaseUse: (read, versionId) =>
          repo.registerReleaseUse(read, { ...hostedOwner, versionId }),
        releaseReleaseUse: (read, versionId) =>
          repo.releaseReleaseUse(read, { ...hostedOwner, versionId }),
      };
      const reads = makePinnedReads(hostedReadOwner);
      const uses = () => registeredReleaseUses(kv, ownerRelease);
      await withEnv(
        {
          ...env,
          SYSTEM_REPO: undefined,
          ZEROSPIN_HOSTED_REGISTRATION: installation,
          ZEROSPIN_VERSION_METADATA: { id: ownerPin.versionId },
        },
        async () => {
          // 2. Keep the first read pending until the second returns.
          const pending = Promise.withResolvers<never>();
          const last = reads.runNamed(
            'countReservations',
            () => pending.promise,
          );
          const result = await reads.runNamed(
            'countReservations',
            async () => ({
              _tag: 'Success' as const,
              success: 1,
            }),
          );
          expect(result).toEqual({ _tag: 'Success', success: 1 });
          expect(uses()).toEqual([
            { ...hostedReadOwner, registrationId: expect.any(String) },
          ]);
          // 3. The last read must release its registration even on failure.
          pending.reject(new Error('Read failed'));
          await expect(last).rejects.toThrow('Read failed');
          expect(uses()).toEqual([]);
        },
      );

      // 4. Releasing the read leaves the retained installation intact.
      const inspect = (buildSha256: string) =>
        repo.hostedDeployment(credential, {
          action: 'inspect',
          spec: withoutAgent,
          modules: [{ release: ownerRelease, buildSha256 }],
        });
      expect(await inspect(ownerPin.buildSha256)).toMatchObject({
        status: 'inspected',
        snapshot: { retainedOwners: [ownerPin] },
      });
      expect(await inspect('f'.repeat(64))).toEqual({
        status: 'incompatible',
        reason:
          'Cannot change accepted release Service agent-reservations@1. Bump its version.',
      });
      await expect(
        prepare(withoutAgent, [
          { ...ownerPin, namespaceIds: { Repo: 'wrong' } },
        ]),
      ).rejects.toThrow('zerospin-owner-release-pin-conflict');
    },
  );
});

/**
 * 1. Start two preparations and pause one before catalog registration.
 * 2. Reject a newer attempt while the first activates and the delayed attempt revalidates.
 * 3. Reuse the serving deployment and replay both earlier outcomes.
 */
it('orders overlapping preparations by successful activation or reuse and replays failures', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({
    system: makeSystem({ name: 'shopping', aggregates: {}, services: {} }),
  });
  const first = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const delayed = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  const rejected = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
  const reuse = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
  await repo.awaitStartup();
  await runInDurableObject(repo, async (instance, state) => {
    const call = (command: unknown) =>
      hostedDeployment({
        command: decodeHostedDeployment(command),
        systemId: getInstanceSystemId(),
        kv: state.storage.kv,
        db: instance.db,
        commitWithRecovery: async persist => persist(),
        awaitReadiness: async () => [],
      });
    const candidate = {
      action: 'begin',
      spec,
      modules: [],
      expectedServingOrder: 0,
      expectedCatalogOrder: 0,
    };
    // 1. Both attempts prepare against the same serving order.
    expect(await call({ ...candidate, ...first })).toEqual({ status: 'ready' });
    expect(await call({ ...candidate, ...delayed })).toEqual({
      status: 'ready',
    });
    // 2. Only a successful decision advances the order.
    const failure = await call({
      action: 'fail',
      ...rejected,
      reason: 'Provider rejected the upload.',
    });
    expect(failure).toMatchObject({ outcome: 'failed', servingOrder: 0 });
    const activation = await call({ action: 'commit', ...first, pins: [] });
    expect(activation).toMatchObject({ outcome: 'activated', servingOrder: 1 });
    expect(await call({ action: 'commit', ...delayed, pins: [] })).toEqual({
      status: 'retryPreparation',
    });
    expect(
      await call({
        ...candidate,
        ...delayed,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
      }),
    ).toEqual({ status: 'ready' });
    // 3. Reuse supersedes the delayed commit, preserving the prior failure.
    expect(
      await call({
        ...candidate,
        ...reuse,
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
      }),
    ).toEqual({ status: 'ready' });
    expect(await call({ action: 'commit', ...reuse, pins: [] })).toMatchObject({
      outcome: 'reused',
      servingOrder: 4,
      servingAttemptId: first.attemptId,
    });
    expect(
      await call({ action: 'commit', ...delayed, pins: [] }),
    ).toMatchObject({
      outcome: 'superseded',
      servingOrder: 4,
    });
    for (const action of [
      { action: 'receipt' },
      { action: 'fail', reason: 'late rejection' },
    ]) {
      expect(await call({ ...action, ...delayed })).toMatchObject({
        outcome: 'superseded',
        servingOrder: 4,
      });
    }
    expect(await call({ action: 'receipt', ...rejected })).toMatchObject({
      outcome: 'failed',
      servingOrder: 4,
      reason: 'Provider rejected the upload.',
    });
  });
});

/**
 * 1. Serve an Aggregate and register an existing instance.
 * 2. Interrupt Service startup, then encounter an unrecoverable Aggregate adapter failure.
 * 3. Replay the failure and resume an older preparation against the same catalog.
 * 4. Hold materialization until the previously serving order and pending result are verified.
 */
it('waits for owner materialization before confirming a hosted release without Agents', async () => {
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      aggregates: { account: system.aggregates.account },
      services: {
        'agent-reservations': { releases: { 1: agentReservationsV1 } },
      },
    }),
  });
  const release = { serviceName: 'agent-reservations', serviceVersion: 1 };
  const modules = [
    { release, buildSha256: 'a'.repeat(64) },
    {
      release: { aggregateName: 'account', aggregateVersion: 1 },
      buildSha256: 'b'.repeat(64),
    },
  ];
  const pins = modules.map(module => ({
    ...module,
    installationId: crypto.randomUUID(),
    versionId: 'v1',
    namespaceIds: { Repo: 'owner' },
  }));
  const first = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const attempt = newAttempt(2);
  const refused = newAttempt(3);
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (_, state) => {
      const credential = 'hosted-readiness';
      const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
      const repo = new SystemRepo(state, routing);
      const execute = (command: unknown) =>
        withEnv(routing, () => repo.hostedDeployment(credential, command));
      // 1. An existing Aggregate must initialize even without an Agent.
      const initial = makeSystemSpec({
        system: makeSystem({
          name: 'shopping',
          aggregates: { account: system.aggregates.account },
          services: {},
        }),
      });
      await execute({
        action: 'begin',
        ...first,
        expectedServingOrder: 0,
        expectedCatalogOrder: 0,
        spec: initial,
        modules: modules.slice(1),
      });
      const serving = await execute({
        action: 'commit',
        ...first,
        pins: pins.slice(1),
      });
      expect(serving).toMatchObject({ outcome: 'activated', servingOrder: 1 });
      await repo.registerAggregate({
        aggregateName: 'account',
        aggregateId: 'acc_warm',
      });
      // 2. Interrupted startup stays pending. A typed adapter failure is terminal.
      const entered = Promise.withResolvers<void>();
      const materialized = Promise.withResolvers<void>();
      const done = {
        result: { _tag: 'Success', success: undefined },
        telemetry: emptyTelemetryBatch(),
      };
      const enroll = vi
        .fn(
          async ({
            attemptId,
            acceptanceOrder,
            catalogOrder,
          }: IHostedCatalogCommit) => ({
            ...done,
            result: {
              _tag: 'Success',
              success: { attemptId, acceptanceOrder, catalogOrder },
            },
          }),
        )
        .mockRejectedValueOnce(new Error('lost enrollment reply'));
      Reflect.set(routing, 'SERVICE_CHAIN', {
        getByName: () => ({ enrollServiceReleases: enroll }),
      });
      const startService = vi
        .fn(async () => done)
        .mockRejectedValueOnce(new Error('interrupted owner startup'));
      Reflect.set(routing, 'SERVICE_VERSION_REPO', {
        getByName: () => ({ awaitStartup: startService }),
      });
      const enrollAggregate = vi.fn(async () => done);
      Reflect.set(routing, 'AGGREGATE_CHAIN', {
        getByName: () => ({ enrollAggregateReleases: enrollAggregate }),
      });
      const startAggregate = vi
        .fn(async () => {
          entered.resolve();
          await materialized.promise;
          return done;
        })
        .mockRejectedValueOnce(new Error('hosted-owner-adapter-refused'));
      Reflect.set(routing, 'AGGREGATE_VERSION_REPO', {
        getByName: () => ({ awaitStartup: startAggregate }),
      });
      const begin = {
        action: 'begin',
        expectedServingOrder: 1,
        expectedCatalogOrder: 1,
        spec,
        modules,
      };
      await execute({ ...begin, ...attempt });
      await execute({ ...begin, ...refused });
      const rejectedCommit = { action: 'commit', ...refused, pins };
      await expect(execute(rejectedCommit)).rejects.toThrow(
        'lost enrollment reply',
      );
      expect(startService).not.toHaveBeenCalled();
      // A lost reply can resume the active attempt against its original inspection.
      expect(await execute({ ...begin, ...refused })).toEqual({
        status: 'ready',
      });
      await expect(execute(rejectedCommit)).rejects.toThrow(
        'interrupted owner startup',
      );
      expect(await execute({ action: 'receipt', ...refused })).toEqual({
        status: 'pending',
      });
      expect(recoverableOwnerInitialization(state.storage.kv)).toBeDefined();
      const failure = await execute(rejectedCommit);
      expect(recoverableOwnerInitialization(state.storage.kv)).toBeUndefined();
      expect(failure).toMatchObject({
        outcome: 'failed',
        reason:
          'Cannot initialize Aggregate account@1. Historical command adaptation failed.',
        servingOrder: 1,
      });
      // 3. The failed attempt enrolled Services but did not supersede the earlier preparation.
      expect(enroll).toHaveBeenLastCalledWith({
        ...refused,
        catalogOrder: 2,
        releases: [{ version: 1 }],
      });
      expect(await execute(rejectedCommit)).toEqual(failure);
      expect(await execute({ action: 'receipt', ...refused })).toEqual(failure);
      // Both a delayed commit and a stale begin must re-inspect the newly installed pins.
      expect(await execute({ action: 'commit', ...attempt, pins })).toEqual({
        status: 'retryPreparation',
      });
      expect(await execute({ ...begin, ...attempt })).toEqual({
        status: 'retryPreparation',
      });
      expect(await execute({ action: 'inspect', spec, modules })).toMatchObject(
        {
          status: 'inspected',
          snapshot: { servingOrder: 1, catalogOrder: 2, pins },
        },
      );
      expect(
        await execute({ ...begin, ...attempt, expectedCatalogOrder: 2 }),
      ).toEqual({
        status: 'ready',
      });
      expect(state.storage.kv.get(PENDING_OWNER_INITIALIZATION)).toEqual({
        hash: spec.hash,
        hosted: {
          ...refused,
          catalogOrder: 2,
          owners: {
            services: [
              { serviceName: release.serviceName, startupVersions: [1] },
            ],
          },
        },
      });
      // 4. The older attempt must get a newer catalog order before materialization.
      const commit = execute({ action: 'commit', ...attempt, pins });
      try {
        expect(await Promise.race([entered.promise, commit])).toBeUndefined();
        expect(enroll).toHaveBeenLastCalledWith({
          ...attempt,
          catalogOrder: 3,
          releases: [{ version: 1 }],
        });
        expect(enrollAggregate).toHaveBeenCalled();
        expect(startService).toHaveBeenCalledTimes(3);
        expect(await execute({ action: 'receipt', ...attempt })).toEqual({
          status: 'pending',
        });
        expect(
          await execute({
            action: 'fail',
            ...attempt,
            reason: 'late rejection',
          }),
        ).toEqual({ status: 'pending' });
        expect(
          await execute({
            action: 'begin',
            attemptId: crypto.randomUUID(),
            acceptanceOrder: 4,
            expectedServingOrder: 1,
            expectedCatalogOrder: 1,
            spec,
            modules,
          }),
        ).toEqual({ status: 'pending' });
        expect(await execute({ action: 'read' })).toMatchObject({
          servingOrder: 1,
          servingAttemptId: first.attemptId,
        });
        const { namespaceIds: _namespaceIds, versionId, ...scope } = pins[1]!;
        expect(
          (await repo.getHostedSystemSpec(credential, scope, versionId)).result
            ._tag,
        ).toBe('Success');
      } finally {
        materialized.resolve();
      }
      expect(await commit).toMatchObject({
        outcome: 'activated',
        servingOrder: 2,
      });
      expect(
        state.storage.kv.get(PENDING_OWNER_INITIALIZATION),
      ).toBeUndefined();

      // A lost acknowledgement of an empty membership update still needs a retry.
      const omission = newAttempt(4);
      expect(
        await execute({
          action: 'begin',
          ...omission,
          spec: initial,
          modules: modules.slice(1),
          expectedServingOrder: 2,
          expectedCatalogOrder: 3,
        }),
      ).toEqual({ status: 'ready' });
      const emptyCommit = {
        action: 'commit',
        ...omission,
        pins: pins.slice(1),
      };
      enroll.mockRejectedValueOnce(new Error('lost omission reply'));
      await expect(execute(emptyCommit)).rejects.toThrow('lost omission reply');
      expect(await execute(emptyCommit)).toMatchObject({
        outcome: 'activated',
        servingOrder: 4,
      });
      expect(enroll).toHaveBeenLastCalledWith({
        ...omission,
        catalogOrder: 4,
        releases: [],
      });
    },
  );
});

/**
 * 1. Lose the first Agent activation reply after registering the catalog.
 * 2. Resume on a cold SystemRepo and wait for the snapshot acknowledgement.
 * 3. Advance the serving order by reuse and check historical outcomes.
 * 4. Inspect candidate additions and prohibited changes without mutating storage.
 * 5. Fail a new Agent installation, retry in a new attempt and replay the failure.
 */
it('keeps the successful reuse order and resumes activation interrupted after catalog persistence', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = hostedSpec;
  const owner = { serviceName: 'agent-reservations', serviceVersion: 1 };
  const agent = { ...owner, agentName: 'service-expiry', agentVersion: 1 };
  const buildSha256 =
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  const modules = [owner, agent].map(release => ({ release, buildSha256 }));
  const pins = modules.map((m, i) => ({
    ...m,
    installationId: crypto.randomUUID(),
    versionId: 'version-' + i,
    namespaceIds: { Repo: 'namespace-' + i },
  }));
  const first = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const later = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
  await runInDurableObject(repo, async (instance, state) => {
    await expect(
      instance.hostedDeployment('invalid', { action: 'read' }),
    ).rejects.toThrow('hosted-deployment-unauthorized');
    // 1. Persist the catalog before losing the first activation reply.
    const credential = 'hosted-history-test';
    const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
    let hosted = new SystemRepo(state, routing);
    const snapshot = Promise.withResolvers<void>();
    const installing = Promise.withResolvers<void>();
    const reply = (error: string | null) => ({
      result: { _tag: 'Success', success: error },
      telemetry: emptyTelemetryBatch(),
    });
    const initialize = vi
      .fn(async () => {
        installing.resolve();
        await snapshot.promise;
        return reply(null);
      })
      .mockRejectedValueOnce(new Error('lost activation reply'));
    const ownerNamespace = {
      getByName: () => ({
        awaitStartup: async () => reply(null),
        enrollServiceReleases: async (request: IHostedCatalogCommit) => ({
          result: { _tag: 'Success', success: request },
          telemetry: emptyTelemetryBatch(),
        }),
      }),
    };
    Reflect.set(routing, 'SERVICE_CHAIN', ownerNamespace);
    Reflect.set(routing, 'SERVICE_VERSION_REPO', ownerNamespace);
    const address = {
      systemId: getInstanceSystemId(),
      serviceName: owner.serviceName,
      agentName: agent.agentName,
    };
    Reflect.set(routing, 'ZEROSPIN_HOSTED_INSTANCE_ROUTING', {
      initializeAgentRepo: initialize,
      preflightAgentStorage: async () => ({
        result: { _tag: 'Success', success: undefined },
        telemetry: emptyTelemetryBatch(),
      }),
    });
    const execute = (command: unknown) =>
      withEnv(routing, () => hosted.hostedDeployment(credential, command));
    expect(
      await execute({
        action: 'begin',
        ...first,
        spec,
        modules,
        expectedServingOrder: 0,
        expectedCatalogOrder: 0,
      }),
    ).toEqual({ status: 'ready' });
    await expect(execute({ action: 'commit', ...first, pins })).rejects.toThrow(
      'lost activation reply',
    );
    expect(initialize).toHaveBeenCalledWith(address, {
      expectedBinding: { serviceVersion: 1, agentVersion: 1 },
      importAttempt: 1,
    });
    // The new Agent can register and install its snapshot before the deployment result is visible.
    expect(await instance.hasAcceptedSystemSpec(spec.hash)).toBe(true);
    // 2. After a cold activation, the Organization retry joins the alarm's recovery.
    withEnv(routing, () => {
      hosted = new SystemRepo(state, routing);
    });
    await withEnv(routing, () => hosted.alarm());
    await installing.promise;
    const retry = execute({ action: 'commit', ...first, pins });
    expect(initialize).toHaveBeenLastCalledWith(address, {
      expectedBinding: { serviceVersion: 1, agentVersion: 1 },
      importAttempt: 1,
    });
    expect(await execute({ action: 'receipt', ...first })).toEqual({
      status: 'pending',
    });
    expect(await execute({ action: 'read' })).toMatchObject({
      servingOrder: 0,
    });
    snapshot.resolve();
    await retry;
    expect(initialize).toHaveBeenCalledTimes(2);
    expect(await execute({ action: 'receipt', ...first })).toMatchObject({
      outcome: 'activated',
      servingOrder: 1,
    });
    // 3. Reuse orders the decision without changing the serving deployment.
    const beginLater = { action: 'begin', ...later, spec, modules };
    expect(
      await execute({
        ...beginLater,
        expectedServingOrder: 0,
        expectedCatalogOrder: 1,
      }),
    ).toEqual({
      status: 'retryPreparation',
    });
    await execute({
      ...beginLater,
      expectedServingOrder: 1,
      expectedCatalogOrder: 1,
    });
    const reuse = await execute({ action: 'commit', ...later, pins });
    expect(reuse).toMatchObject({
      outcome: 'reused',
      servingAttemptId: first.attemptId,
      servingOrder: 3,
    });
    const stale = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    const superseded = await execute({
      action: 'begin',
      ...stale,
      expectedServingOrder: 3,
      expectedCatalogOrder: 1,
      spec,
      modules,
    });
    expect(superseded).toMatchObject({
      outcome: 'superseded',
      servingOrder: 3,
    });
    expect(await execute({ action: 'receipt', ...stale })).toEqual(superseded);
    expect(await execute({ action: 'commit', ...first, pins })).toMatchObject({
      outcome: 'activated',
      servingOrder: 3,
    });

    const firstAgent = pins[1]!;
    const originalScope = {
      release: agent,
      buildSha256: firstAgent.buildSha256,
      installationId: firstAgent.installationId,
    };
    expect(
      (
        await hosted.registerHostedRepo(
          credential,
          originalScope,
          registration,
          firstAgent.versionId,
        )
      ).result._tag,
    ).toBe('Success');

    // 4. Inspect new and incompatible declarations against the retained catalog.
    const ownerSpec = spec.services[owner.serviceName]!;
    const versions = ownerSpec.agentVersions[agent.agentName]!;
    const oldAgent = versions[1]!;
    const additionalOwner = { ...owner, serviceVersion: 2 };
    const anotherOwner = {
      release: additionalOwner,
      buildSha256: 'b'.repeat(64),
    };
    const bothOwners = {
      ...ownerSpec,
      releases: {
        ...ownerSpec.releases,
        2: { ...ownerSpec.releases[1]!, version: 2, branchFrom: 1 },
      },
    };
    const newBuilds = [...modules, anotherOwner];
    const candidate = {
      ...spec,
      services: { [owner.serviceName]: bothOwners },
    };
    const inspect = (input: typeof spec, builds: typeof modules) =>
      execute({
        action: 'inspect',
        spec: { ...input, hash: hashSystemSpec(input) },
        modules: builds,
      });
    const storageBefore = await state.storage.list();
    const alarmBefore = await state.storage.getAlarm();
    const schemaBefore = state.storage.sql
      .exec('SELECT * FROM sqlite_master')
      .toArray();
    withEnv(routing, () => {
      hosted = new SystemRepo(state, routing);
    });
    const catalogBefore = state.storage.sql
      .exec('SELECT * FROM acceptedSystemSpecs')
      .toArray();
    const inspected = {
      status: 'inspected',
      snapshot: { servingOrder: 3, catalogOrder: 1, pins },
    };
    expect(await inspect(spec, modules)).toMatchObject(inspected);
    expect(await inspect(candidate, newBuilds)).toMatchObject(inspected);
    expect(
      await inspect(candidate, [
        { release: owner, buildSha256: 'b'.repeat(64) },
        modules[1]!,
        anotherOwner,
      ]),
    ).toEqual({
      status: 'incompatible',
      reason:
        'Cannot change accepted release Service agent-reservations@1. Bump its version.',
    });
    const replace = {
      status: 'incompatible',
      reason:
        'Cannot replace Agent service-expiry on Service agent-reservations@1.',
    };
    expect(
      await inspect(candidate, [
        modules[0]!,
        { release: agent, buildSha256: 'b'.repeat(64) },
        anotherOwner,
      ]),
    ).toEqual(replace);
    expect(
      await inspect({ ...candidate, serviceAgents: {} }, [
        modules[0]!,
        anotherOwner,
      ]),
    ).toEqual({
      status: 'incompatible',
      reason:
        'Cannot remove Agent service-expiry on Service agent-reservations@1.',
    });
    // A missing or truncated KV manifest cannot authorize removal from the SQL catalog.
    const pinKey = 'hosted-pins:' + spec.hash;
    for (const partial of [undefined, [pins[0]!]]) {
      if (partial) state.storage.kv.put(pinKey, partial);
      else state.storage.kv.delete(pinKey);
      const damaged = await state.storage.list();
      expect(
        await inspect({ ...candidate, serviceAgents: {} }, [
          modules[0]!,
          anotherOwner,
        ]),
      ).toEqual({
        status: 'incompatible',
        reason:
          'Cannot verify the installed Worker pins for the accepted SystemSpec.',
      });
      expect(await state.storage.list()).toEqual(damaged);
    }
    state.storage.kv.put(pinKey, pins);
    for (const [agentVersion, serviceVersion] of [
      [2, 1],
      [1, 2],
    ] as const) {
      const selection = { serviceVersion, agentVersion };
      const replacement = {
        ...candidate,
        services: {
          [owner.serviceName]: {
            ...bothOwners,
            agentVersions: {
              [agent.agentName]: {
                ...versions,
                [agentVersion]: {
                  ...oldAgent,
                  agentVersion,
                  ownerReleaseVersion: serviceVersion,
                },
              },
            },
          },
        },
        serviceAgents: {
          [owner.serviceName]: { [agent.agentName]: selection },
        },
      };
      expect(
        await inspect(replacement, [
          modules[0]!,
          { release: { ...agent, ...selection }, buildSha256 },
          anotherOwner,
        ]),
      ).toEqual(replace);
    }

    const reminder = { ...agent, agentName: 'reminder' };
    const addition = {
      ...spec,
      services: {
        [owner.serviceName]: {
          ...ownerSpec,
          agentVersions: {
            ...ownerSpec.agentVersions,
            reminder: { 1: { ...oldAgent, name: reminder.agentName } },
          },
        },
      },
      serviceAgents: {
        [owner.serviceName]: {
          ...spec.serviceAgents[owner.serviceName],
          reminder: { serviceVersion: 1, agentVersion: 1 },
        },
      },
    };
    const nextModules = [...modules, { release: reminder, buildSha256 }];
    expect(await inspect(addition, nextModules)).toMatchObject(inspected);
    expect(await state.storage.list()).toEqual(storageBefore);
    expect(await state.storage.getAlarm()).toEqual(alarmBefore);
    expect(
      state.storage.sql.exec('SELECT * FROM sqlite_master').toArray(),
    ).toEqual(schemaBefore);
    expect(
      state.storage.sql.exec('SELECT * FROM acceptedSystemSpecs').toArray(),
    ).toEqual(catalogBefore);
    state.storage.kv.delete(USER_BOUND_ACTOR_STORAGE_KEY);
    withEnv(routing, () => {
      hosted = new SystemRepo(state, routing);
    });
    expect(await inspect(spec, modules)).toEqual({
      status: 'incompatible',
      reason: 'Installed Instance Worker requires a runtime upgrade.',
    });
    expect(state.storage.kv.get(USER_BOUND_ACTOR_STORAGE_KEY)).toBeUndefined();
    state.storage.kv.put(USER_BOUND_ACTOR_STORAGE_KEY, true);
    withEnv(routing, () => {
      hosted = new SystemRepo(state, routing);
    });
    const changed = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
    expect(
      await execute({
        action: 'begin',
        ...changed,
        spec,
        expectedServingOrder: 3,
        expectedCatalogOrder: 1,
        modules: [modules[0], { release: agent, buildSha256: 'c'.repeat(64) }],
      }),
    ).toMatchObject({
      outcome: 'failed',
      reason: replace.reason,
      servingOrder: 3,
    });

    // 5. Preserve an installation failure even when the next attempt activates.
    const change = { attemptId: crypto.randomUUID(), acceptanceOrder: 5 };
    const nextPins = [
      ...pins,
      {
        release: reminder,
        buildSha256,
        installationId: crypto.randomUUID(),
        versionId: 'reminder-version',
        namespaceIds: { Repo: 'reminder-namespace' },
      },
    ];
    initialize.mockResolvedValueOnce(reply('invalid wake deadline'));
    await execute({
      action: 'begin',
      ...change,
      expectedServingOrder: 3,
      expectedCatalogOrder: 1,
      spec: { ...addition, hash: hashSystemSpec(addition) },
      modules: nextModules,
    });
    const commit = { action: 'commit', ...change, pins: nextPins };
    const failure = await execute(commit);
    expect(failure).toMatchObject({
      outcome: 'failed',
      reason: expect.stringMatching(/reminder.*invalid wake deadline/),
      servingOrder: 3,
    });
    expect(await execute({ action: 'receipt', ...change })).toEqual(failure);
    expect(await execute(commit)).toEqual(failure);
    const repaired = { attemptId: crypto.randomUUID(), acceptanceOrder: 6 };
    await execute({
      action: 'begin',
      ...repaired,
      expectedServingOrder: 3,
      expectedCatalogOrder: 2,
      spec: { ...addition, hash: hashSystemSpec(addition) },
      modules: nextModules,
    });
    expect(
      await execute({ action: 'commit', ...repaired, pins: nextPins }),
    ).toMatchObject({
      outcome: 'activated',
      servingOrder: 6,
    });
    expect(await execute({ action: 'receipt', ...change })).toMatchObject({
      outcome: 'failed',
      reason: expect.stringMatching(/reminder.*invalid wake deadline/),
      servingOrder: 6,
      servingAttemptId: repaired.attemptId,
    });
  });
});

const agentProgramHash =
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const reply = (error: string | null) => ({
  result: { _tag: 'Success', success: error },
  telemetry: emptyTelemetryBatch(),
});

function hostedAggregateAgents(state: DurableObjectState) {
  const aggregateName = 'agent-account';
  const owner = { aggregateName, aggregateVersion: 1 };
  const agent = { ...owner, agentName: 'aggregate-expiry', agentVersion: 1 };
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      aggregates: { 'agent-account': system.aggregates['agent-account'] },
    }),
  });
  const modules = [owner, agent].map(release => ({
    release,
    buildSha256: agentProgramHash,
  }));
  const pins = modules.map((module, i) => ({
    ...module,
    installationId: crypto.randomUUID(),
    versionId: 'v' + i,
    namespaceIds: { Repo: 'namespace-' + i },
  }));
  const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
  const catalog = new SystemRepo(state, routing);
  const deploy = catalog.hostedDeployment.bind(catalog, credential);
  const enroll = vi.fn(async () => reply(null));
  const startup = vi.fn<() => Promise<void>>();
  const initialize = vi.fn(async (_aggregateId: string) => reply(null));
  // The catalog runs in workerd. Record the owner and Agent RPCs at its hosted bindings.
  Object.assign(routing, {
    AGGREGATE_CHAIN: { getByName: () => ({ enrollAggregateReleases: enroll }) },
    AGGREGATE_VERSION_REPO: {
      getByName: () => ({
        awaitStartup: async () => {
          await startup();
          return reply(null);
        },
      }),
    },
    ZEROSPIN_HOSTED_INSTANCE_ROUTING: {
      initializeAgentRepo: async ({ aggregateId }: { aggregateId: string }) =>
        initialize(aggregateId),
    },
  });
  return {
    routing,
    catalog,
    deploy,
    pins,
    selected: {
      spec,
      modules,
      expectedCatalogOrder: 0,
      expectedServingOrder: 0,
    },
    agent,
    enroll,
    startup,
    initialize,
  };
}

const readyAggregate = {
  aggregateName: 'agent-account',
  aggregateId: 'acc_ready',
};
const retryAggregate = { ...readyAggregate, aggregateId: 'acc_retry' };

it.each(['failed import', 'interrupted Agent RPC'])(
  'retries only the unfinished hosted Aggregate Agent after a %s',
  async failure => {
    await runInDurableObject(
      exports.SystemRepo.getByName('system'),
      async (_, state) => {
        const {
          routing,
          catalog,
          deploy,
          pins,
          selected,
          enroll,
          startup,
          initialize,
        } = hostedAggregateAgents(state);
        const first = newAttempt(1);
        const lost = failure === 'interrupted Agent RPC';
        return withEnv(routing, async () => {
          for (const aggregate of [readyAggregate, retryAggregate]) {
            expect(
              (await catalog.registerAggregate(aggregate)).result._tag,
            ).toBe('Success');
          }
          initialize.mockImplementation(async aggregateId => {
            if (aggregateId === readyAggregate.aggregateId) return reply(null);
            if (lost) throw new Error('Agent RPC interrupted');
            return reply('invalid deadline');
          });
          await deploy({ action: 'begin', ...first, ...selected });
          const commit = deploy({ action: 'commit', ...first, pins });
          if (lost) {
            await expect(commit).rejects.toThrow('Agent RPC interrupted');
          } else {
            expect(await commit).toMatchObject({
              outcome: 'failed',
              reason: expect.stringContaining('invalid deadline'),
            });
          }
          expect(initialize).toHaveBeenCalledWith(readyAggregate.aggregateId);
          expect(enroll).toHaveBeenCalledTimes(2);
          expect(startup).toHaveBeenCalledTimes(2);

          enroll.mockRejectedValue(new Error('successful owner offline'));
          initialize.mockClear().mockResolvedValue(reply(null));
          const next = lost ? first : newAttempt(2);
          if (!lost) {
            await deploy({
              action: 'begin',
              ...next,
              ...selected,
              expectedCatalogOrder: 1,
            });
          }
          expect(
            await deploy({ action: 'commit', ...next, pins }),
          ).toMatchObject({
            outcome: 'activated',
            servingOrder: next.acceptanceOrder,
          });
          expect(initialize).toHaveBeenCalledExactlyOnceWith(
            retryAggregate.aggregateId,
          );
          expect(enroll).toHaveBeenCalledTimes(2);
          expect(startup).toHaveBeenCalledTimes(2);
          expect(
            state.storage.kv.get(PENDING_OWNER_INITIALIZATION),
          ).toBeUndefined();
        });
      },
    );
  },
);

it('retries a later Agent with an unrelated owner offline while a newer hosted attempt waits', async () => {
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (_, state) => {
      const {
        routing,
        catalog,
        deploy,
        pins,
        selected,
        agent,
        enroll,
        startup,
        initialize,
      } = hostedAggregateAgents(state);
      const first = newAttempt(1);
      const retry = newAttempt(2);
      const next = newAttempt(3);
      return withEnv(routing, async () => {
        expect(
          (await catalog.registerAggregate(readyAggregate)).result._tag,
        ).toBe('Success');
        await deploy({ action: 'begin', ...first, ...selected });
        expect(
          await deploy({ action: 'commit', ...first, pins }),
        ).toMatchObject({ outcome: 'activated' });
        expect(initialize).toHaveBeenCalledExactlyOnceWith(
          readyAggregate.aggregateId,
        );
        expect(
          (await catalog.registerAggregate(retryAggregate)).result._tag,
        ).toBe('Success');
        expect(
          (
            await catalog.recordFailedAggregateAgentInstallation({
              ...agent,
              aggregateId: retryAggregate.aggregateId,
            })
          ).result._tag,
        ).toBe('Success');
        enroll.mockRejectedValue(new Error('successful owner offline'));
        const entered = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        initialize.mockClear().mockImplementationOnce(async () => {
          entered.resolve();
          await resume.promise;
          return reply('invalid deadline');
        });
        const reuse = {
          ...selected,
          expectedServingOrder: 1,
          expectedCatalogOrder: 1,
        };
        await deploy({ action: 'begin', ...retry, ...reuse });
        const interrupted = deploy({ action: 'commit', ...retry, pins });
        await entered.promise;
        try {
          expect(await deploy({ action: 'begin', ...next, ...reuse })).toEqual({
            status: 'pending',
          });
        } finally {
          resume.resolve();
        }
        expect(await interrupted).toMatchObject({
          outcome: 'failed',
          reason: expect.stringContaining('invalid deadline'),
        });
        expect(await deploy({ action: 'begin', ...next, ...reuse })).toEqual({
          status: 'ready',
        });
        expect(await deploy({ action: 'commit', ...next, pins })).toMatchObject(
          { outcome: 'reused', servingOrder: 3 },
        );
        expect(initialize.mock.calls).toEqual([
          [retryAggregate.aggregateId],
          [retryAggregate.aggregateId],
        ]);
        expect(enroll).toHaveBeenCalledTimes(1);
        expect(startup).toHaveBeenCalledTimes(1);
      });
    },
  );
});

it.each(['Aggregate startup', 'Agent initialization'])(
  'keeps a newer hosted attempt pending during %s',
  async phase => {
    await runInDurableObject(
      exports.SystemRepo.getByName('system'),
      async (_, state) => {
        const {
          routing,
          catalog,
          deploy,
          pins,
          selected,
          startup,
          initialize,
        } = hostedAggregateAgents(state);
        const first = newAttempt(1);
        const next = newAttempt(2);
        const entered = Promise.withResolvers<void>();
        const resume = Promise.withResolvers<void>();
        if (phase === 'Aggregate startup') {
          startup.mockImplementationOnce(async () => {
            entered.resolve();
            await resume.promise;
          });
        } else {
          initialize.mockImplementationOnce(async () => {
            entered.resolve();
            await resume.promise;
            return reply(null);
          });
        }
        return withEnv(routing, async () => {
          expect(
            (await catalog.registerAggregate(readyAggregate)).result._tag,
          ).toBe('Success');
          await deploy({ action: 'begin', ...first, ...selected });
          const old = deploy({ action: 'commit', ...first, pins });
          await entered.promise;
          try {
            expect(
              await deploy({
                action: 'begin',
                ...next,
                ...selected,
                expectedCatalogOrder: 1,
              }),
            ).toEqual({ status: 'pending' });
            expect(
              state.storage.kv.get(PENDING_OWNER_INITIALIZATION),
            ).toMatchObject({ hosted: first });
          } finally {
            resume.resolve();
          }
          expect(await old).toMatchObject({
            outcome: 'activated',
            servingOrder: 1,
          });
          await deploy({
            action: 'begin',
            ...next,
            ...selected,
            expectedCatalogOrder: 1,
            expectedServingOrder: 1,
          });
          expect(
            await deploy({ action: 'commit', ...next, pins }),
          ).toMatchObject({ outcome: 'reused', servingOrder: 2 });
          expect(initialize).toHaveBeenCalledTimes(1);
          expect(startup).toHaveBeenCalledTimes(1);
        });
      },
    );
  },
);

it('prints complete escaping invocation failures without changing their values', async () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = { code: 'invocation-failed', detail: 'pending write failed' };
  await expect(
    config.managedRuntime.runPromise(runWorkerInvocation(Effect.fail(failure))),
  ).rejects.toBe(failure);
  expect(output).toHaveBeenCalledTimes(1);
  expect(output.mock.calls[0]?.[0]).toContain('[zerospin] runWorkerInvocation');
  expect(output.mock.calls[0]?.[0]).toContain('invocation-failed');
  expect(output.mock.calls[0]?.[0]).toContain('pending write failed');

  output.mockClear();
  expect(
    await config.managedRuntime.runPromise(
      runWorkerInvocation(Effect.succeed('ready')),
    ),
  ).toBe('ready');
  await config.managedRuntime.runPromiseExit(
    runWorkerInvocation(Effect.interrupt),
  );
  expect(output).not.toHaveBeenCalled();

  const cause = Cause.combine(Cause.fail(failure), Cause.interrupt());
  const exit = await config.managedRuntime.runPromiseExit(
    runWorkerInvocation(Effect.failCause(cause)),
  );
  expect(exit).toEqual(Exit.failCause(cause));
  expect(output).toHaveBeenCalledTimes(1);
  expect(output.mock.calls[0]?.[0]).toContain('invocation-failed');

  output.mockImplementation(() => {
    throw new Error('diagnostic sink unavailable');
  });
  await expect(
    config.managedRuntime.runPromise(runWorkerInvocation(Effect.fail(failure))),
  ).rejects.toBe(failure);
});

aggregateTest(
  'prints the final synchronous AggregateVersionRepo construction failure before rethrowing',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const chain = env.AGGREGATE_VERSION_CHAIN.getByName(
      Effect.runSync(
        aggregateVersionChainNameUtils.makeName({
          systemId,
          aggregateId: 'acc_construction',
          aggregateName: 'account',
          aggregateVersion: 1,
        }),
      ),
    );
    const output = vi.spyOn(console, 'error').mockImplementation(() => {});
    await runInDurableObject(chain, (_chain, state) => {
      expect(() => new AggregateVersionRepo(state, env)).toThrow();
      expect(
        output.mock.calls.map(([message]) => message).join('\n'),
      ).toContain('[zerospin] AGGREGATE_VERSION_REPO.initialize');
      expect(
        output.mock.calls.map(([message]) => message).join('\n'),
      ).toContain(systemId);

      output.mockClear();
      const SuspendedRepo = makeMigratableDORepo(
        DurableObject<Cloudflare.Env>,
        {
          namespaceBinding: 'AGGREGATE_VERSION_REPO',
          managedRuntime: config.managedRuntime,
          runInvocation: runWorkerInvocation,
          encodeRpcOutcome: makeWorkerRpcEnvelope,
          migratableDORepoConfig: {
            nameUtils: {
              ...aggregateVersionRepoNameUtils,
              parseName: () =>
                Effect.never.pipe(
                  Effect.ensuring(
                    Effect.die(new Error('initialization cleanup failed')),
                  ),
                ),
            },
            dbConfig: () => Effect.succeed(systemRepoDbConfig),
            bootstrap: null,
            migrations: [],
          },
        },
      );
      expect(() => new SuspendedRepo(state, env)).toThrow();
      expect(
        output.mock.calls.map(([message]) => message).join('\n'),
      ).toContain('initialization cleanup failed');
    });
  },
);

/**
 * 1. Reject activation with a typed payload adapter failure.
 * 2. Preserve the original timeout for a retryable replay request.
 */
aggregateTest(
  'marks an AggregateVersionRepo construction failure only for a hosted adapter refusal',
  async () => {
    const systemId = getInstanceSystemId();
    const registered = await env.SYSTEM_REPO.getByName(
      'system',
    ).registerSystemSpec({
      spec: makeSystemSpec({ system }),
    });
    expect(registered.result._tag).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${systemId}/acc_refused/account/1`,
    );
    await runInDurableObject(repo, async (_, state) => {
      const hosted = { ...env };
      Reflect.set(hosted, 'ZEROSPIN_HOSTED_REGISTRATION', {
        getInstanceSystemId: async () => systemId,
        registerRepo: async () => ({
          result: { _tag: 'Success', success: undefined },
          telemetry: emptyTelemetryBatch(),
        }),
      });
      vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(state, 'blockConcurrencyWhile').mockImplementation(callback =>
        callback(),
      );
      const startup = vi.spyOn(AggregateVersionRepo.prototype, 'onRepoStartup');
      await withEnv(hosted, async () => {
        // 1. A permanent refusal crosses the activation gate as an exact marker.
        startup.mockReturnValueOnce(
          Effect.fail(makeZerospinError('contract-payload-adapter-failed')),
        );
        await expect(
          new AggregateVersionRepo(state, hosted).awaitStartup(),
        ).rejects.toThrow(new Error('hosted-owner-adapter-refused'));
        // 2. A timeout retains its retryable cause.
        startup.mockReturnValueOnce(
          Effect.fail(makeZerospinError('aggregate-replay-adapter-timeout')),
        );
        await expect(
          new AggregateVersionRepo(state, hosted).awaitStartup(),
        ).rejects.toThrow('aggregate-replay-adapter-timeout');
      });
    });
  },
);

it('hands native Errors to the Durable Object activation gate', async () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failure = await Effect.runPromise(
    encodeError(
      makeZerospinError({
        code: 'activation-replay-failed',
        message: 'Missing down adapter for replayFixture',
      }),
    ),
  );
  const repo = exports.SystemRepo.getByName('system');
  await runInDurableObject(repo, async (_repo, state) => {
    vi.spyOn(state, 'blockConcurrencyWhile').mockImplementation(callback =>
      callback(),
    );
    vi.spyOn(SystemRepo.prototype, 'onRepoStartup').mockReturnValue(
      Effect.fail(failure),
    );
    const startup = new SystemRepo(state, env).awaitStartup();

    await expect(startup).rejects.toBeInstanceOf(Error);
    await expect(startup).rejects.toThrow(failure.message);
  });
  expect(output.mock.calls.map(([message]) => message).join('\n')).toContain(
    failure.message,
  );
});

it('prints cleanup defects during actual fiber cancellation', async () => {
  const output = vi.spyOn(console, 'error').mockImplementation(() => {});
  await config.managedRuntime.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const fiber = yield* Effect.forkChild(
        runWorkerInvocation(
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.ensuring(
              Effect.die(new Error('interrupted cleanup failed')),
            ),
          ),
        ),
      );
      yield* Deferred.await(started);
      yield* Fiber.interrupt(fiber);
    }),
  );
  expect(output).toHaveBeenCalledTimes(1);
  expect(output.mock.calls[0]?.[0]).toContain('interrupted cleanup failed');
});

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: {
        SystemRepo: typeof SystemRepo;
        AggregateChain: typeof AggregateChain;
      };
      durableNamespaces: 'SystemRepo' | 'AggregateChain';
    }
  }
}

const viewer = {
  kind: 'aggregateActor',
  aggregateId: 'acc_ticket',
  aggregateName: 'account',
  aggregateVersion: 1,
  nodeId: null,
  claims: {
    aggregateId: 'acc_ticket',
    identity: { userId: 'one' },
    claims: {},
    projection: {},
    identityBindings: {},
  },
  aggregateSessionLock: {
    aggregateName: 'account',
    aggregateVersion: 1,
    identity: encodeShape(makeIdentity({ userId: primitives.text() })),
    identityBindings: {},
    sessionName: 'viewer',
    origin: { kind: 'actor', actorName: 'viewer', actorVersion: 1 },
    models: {},
    contracts: {
      receiveCommand: { commandName: 'receiveCommand', version: 1 },
    },
  },
} satisfies ISessionAdmission;
const operator = {
  kind: 'serviceActor',
  projection: {},
  serviceName: 'reservations',
  serviceVersion: 1,
  nodeId: null,
  claims: { identity: { userId: 'one' }, claims: { department: 'tickets' } },
  serviceSessionLock: {
    serviceName: 'reservations',
    serviceVersion: 1,
    identity: encodeShape(makeIdentity({ userId: primitives.text() })),
    identityBindings: {},
    sessionName: 'operator',
    actorName: 'operator',
    actorVersion: 1,
    contracts: {
      createReservation: { commandName: 'createReservation', version: 1 },
      performReservationWork: {
        commandName: 'performReservationWork',
        version: 1,
      },
    },
    models: { reservation: { modelName: 'reservation', version: 1 } },
  },
} satisfies ISessionAdmission;
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

aggregateTest(
  'rejects invalid Session requests before activating a cold AggregateVersionRepo',
  async () => {
    const {
      aggregateName,
      aggregateVersion,
      aggregateId,
      claims,
      aggregateSessionLock,
    } = viewer;
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      Effect.runSync(
        aggregateVersionRepoNameUtils.makeName({
          systemId,
          aggregateName,
          aggregateVersion,
          aggregateId,
        }),
      ),
    );
    const valid = {
      sessionName: aggregateSessionLock.sessionName,
      aggregateSessionLock,
      claims,
    };
    const invalid = { ...claims, identity: { userId: 42 } };
    const subject = {
      actorName: aggregateSessionLock.origin.actorName,
      origin: 'session' as const,
      claims,
    };
    const invalidSessions = [
      [
        'zero Aggregate version',
        {
          aggregateSessionLock: {
            ...aggregateSessionLock,
            aggregateVersion: 0,
          },
        },
        'aggregate-session-lock-invalid',
      ],
      [
        'unknown Session',
        { sessionName: 'writer' },
        'aggregate-session-lock-unsupported',
      ],
      ['non-text user ID', { claims: invalid }, 'authorization-claims-invalid'],
      [
        'expired claims',
        { claims: { ...claims, expiresAt: 0 } },
        'session-access-expired',
      ],
    ] as const;
    for (const [reason, change, code] of invalidSessions) {
      const { result } = await repo.authorizeAggregateSession({
        ...valid,
        ...change,
      });
      expect(result, reason).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
    }
    expect(
      (await repo.checkSessionAccess({ ...subject, claims: invalid })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-access-subject-invalid' },
    });
    expect(await runInDurableObject(repo, readColdStorage)).toEqual(
      emptyStorage,
    );

    const catalog = env.SYSTEM_REPO.getByName('system');
    expect(
      (await catalog.registerSystemSpec({ spec: catalogSpec })).result._tag,
    ).toBe('Success');
    const drift = { ...structuredClone(catalogSpec) };
    Object.assign(drift.aggregates.account!.actorVersions.viewer![1]!, {
      accessSchema: changedAccess,
    });
    drift.hash = hashSystemSpec(drift);
    expect((await catalog.preflightDeployment(drift)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
    expect((await repo.authorizeAggregateSession(valid)).result).toMatchObject({
      _tag: 'Success',
      success: { aggregateSessionLock },
    });
    expect((await repo.checkSessionAccess(subject)).result).toEqual({
      _tag: 'Success',
      success: 0,
    });
    expect(
      (await runInDurableObject(repo, readColdStorage)).tables,
    ).toContainEqual({ name: 'materializationHead' });
  },
);

serviceTest(
  'rejects invalid Session requests before activating a cold ServiceVersionRepo',
  async () => {
    const { serviceName, serviceVersion, claims, serviceSessionLock } =
      operator;
    const repo = env.SERVICE_VERSION_REPO.getByName(
      Effect.runSync(
        serviceVersionRepoNameUtils.makeName({
          systemId,
          serviceName,
          serviceVersion,
        }),
      ),
    );
    const { sessionName, actorName, actorVersion } = serviceSessionLock;
    const valid = { sessionName, serviceSessionLock, claims };
    const invalid = { ...claims, claims: { department: 42 } };
    const subject = {
      actorName,
      actorVersion,
      origin: 'session' as const,
      claims,
    };
    const invalidSubjects = [
      ['empty Actor name', { actorName: '' }, 'session-access-subject-invalid'],
      [
        'non-text department',
        { claims: invalid },
        'authorization-claims-invalid',
      ],
    ] as const;
    for (const [reason, change, code] of invalidSubjects) {
      const { result } = await repo.checkSessionAccess({
        ...subject,
        ...change,
      });
      expect(result, reason).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
    }
    const invalidSessions = [
      [
        'zero Service version',
        { serviceSessionLock: { ...serviceSessionLock, serviceVersion: 0 } },
        'service-session-lock-invalid',
      ],
      [
        'unknown Session',
        { sessionName: 'writer' },
        'service-session-lock-unsupported',
      ],
      [
        'non-text department',
        { claims: invalid },
        'authorization-claims-invalid',
      ],
      [
        'expired claims',
        { claims: { ...claims, expiresAt: 0 } },
        'session-access-expired',
      ],
    ] as const;
    for (const [reason, change, code] of invalidSessions) {
      const { result } = await repo.authorizeServiceSession({
        ...valid,
        ...change,
      });
      expect(result, reason).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
    }
    expect(await runInDurableObject(repo, readColdStorage)).toEqual(
      emptyStorage,
    );

    // Catalog startup also enrolls Service releases. Keep it after the cold assertions.
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect(
      (await catalog.registerSystemSpec({ spec: catalogSpec })).result._tag,
    ).toBe('Success');
    const drift = { ...structuredClone(catalogSpec) };
    Object.assign(drift.services.reservations!.actorVersions.operator![1]!, {
      accessSchema: changedAccess,
    });
    drift.hash = hashSystemSpec(drift);
    expect((await catalog.preflightDeployment(drift)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
    expect((await repo.checkSessionAccess(subject)).result._tag).toBe(
      'Success',
    );
    // The owner RPC returns the validated lock and a commit position only if it initialized.
    // ServiceAccessApi.authorize uses that internal result to construct the public capability.
    expect((await repo.authorizeServiceSession(valid)).result).toEqual({
      _tag: 'Success',
      success: { serviceSessionLock },
    });
    expect(
      (await runInDurableObject(repo, readColdStorage)).tables,
    ).toContainEqual({ name: 'materializationHead' });
  },
);

it('dispatches the native ServiceChain alarm once after schema and activation', async () => {
  const systemRepo = await openCatalog();
  const spec = catalogSpec;

  const nativeEvents: string[] = [];
  const registerRepoMethod = SystemRepo.prototype.registerRepo;
  vi.spyOn(SystemRepo.prototype, 'registerRepo').mockImplementation(
    function (this: SystemRepo, props) {
      const { registration, systemSpecHash } = props;
      if (registration.repoName === `sc_${systemId}/dispatcher`) {
        expect(systemSpecHash).toBe(spec.hash);
        expect(nativeEvents).toEqual([]);
      }
      return registerRepoMethod.call(this, { registration, systemSpecHash });
    },
  );
  const nativeActivation = ServiceChain.prototype.onRepoStartup;
  vi.spyOn(ServiceChain.prototype, 'onRepoStartup').mockImplementation(
    function (this: ServiceChain) {
      if (this.key.serviceName !== 'dispatcher') {
        return nativeActivation.call(this);
      }
      return Effect.sync(() => {
        expect(this.db.select().from(this.schema.commands).all()).toEqual([]);
        nativeEvents.push('activation');
      }).pipe(Effect.andThen(nativeActivation.call(this)));
    },
  );
  const nativeAlarm = ServiceChain.prototype.onAlarm;
  vi.spyOn(ServiceChain.prototype, 'onAlarm').mockImplementation(
    async function (this: ServiceChain) {
      if (this.key.serviceName !== 'dispatcher') return nativeAlarm.call(this);
      expect(nativeEvents).toEqual(['activation']);
      nativeEvents.push('alarm');
      await nativeAlarm.call(this);
    },
  );
  const source = Effect.runSync(
    ServiceChain.getRepo({ key: { systemId, serviceName: 'dispatcher' } }),
  );
  await runInDurableObject(source, (_, { storage }) =>
    storage.setAlarm(Date.now() + 60_000),
  );
  expect(nativeEvents).toEqual([]);
  expect(await runDurableObjectAlarm(source)).toBe(true);
  expect((await source.awaitStartup()).result._tag).toBe('Success');
  expect(nativeEvents).toEqual(['activation', 'alarm']);

  expect(
    (await systemRepo.getRepoRegistrations({ repoType: 'ServiceChain' }))
      .result,
  ).toEqual({
    _tag: 'Success',
    success: expect.arrayContaining([
      {
        repoType: 'ServiceChain',
        repoName: `sc_${systemId}/dispatcher`,
        tableNames: [
          'admissionPosition',
          'finalizedPosition',
          'agentNodeProducers',
          'scheduledCommandAdmissions',
          'nodeProducers',
          'commands',
          'recordedCommandCheckpoints',
          'selectionAssignments',
          'actorCommandOutbox',
          'commandOperationOutbox',
          'externalInvocationProgress',
          'pendingExternalOperations',
          'externalOperationOutbox',
          'replaySubscribers',
        ],
      },
    ]),
  });
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    const rows = db.select().from(schema.repos).all();
    expect(rows.some(row => row.repoType === 'SystemRepo')).toBe(false);
    expect(rows.some(row => row.repoType === 'SystemLogRepo')).toBe(false);
  });
});

it('validates catalog lookup selectors and preserves the accepted declaration after retirement', async () => {
  const catalog = await openCatalog();
  const spec = catalogSpec;
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  const instance = { ...release, aggregateId: 'acc_instance' };
  // @ts-expect-error The native executable lookup requires an exact release.
  const missing = await catalog.getExecutableOwnerSpec();
  const invalidRelease = {
    _tag: 'Failure',
    failure: { code: 'owner-release-invalid' },
  };
  expect(missing.result).toMatchObject(invalidRelease);
  expect((await catalog.getExecutableOwnerSpec(instance)).result).toMatchObject(
    invalidRelease,
  );
  expect((await catalog.getAcceptedSystemSpec(instance)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-invalid' },
  });
  expect((await catalog.getExecutableOwnerSpec(release)).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  await evictDurableObject(catalog);
  expect((await catalog.getExecutableOwnerSpec(release)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'owner-release-retired' },
  });
  expect((await catalog.getAcceptedSystemSpec(release)).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
});

it('inspects successive first registrations during retirement and reports the unreachable AggregateChain until retry', async () => {
  const catalog = await openCatalog();
  const release = { aggregateName: 'account', aggregateVersion: 1 };
  function registration(aggregateId: string) {
    const repoName = `ac_${systemId}/${aggregateId}/account`;
    return {
      release,
      repoName,
      repoType: 'AggregateChain',
      durableObjectId: env.AGGREGATE_CHAIN.idFromName(repoName).toString(),
      registrationId: crypto.randomUUID(),
    } as const;
  }
  const first = registration('acc_first');
  const second = registration('acc_second');
  const third = registration('acc_third');
  expect((await catalog.registerReleaseUse(first)).result._tag).toBe('Success');

  const firstReply = Promise.withResolvers<void>();
  const secondReply = Promise.withResolvers<void>();
  const inspected: string[] = [];
  let loseThirdReply = true;
  const inspect = AggregateChain.prototype.inspectReleaseWork;
  using _inspection = vi
    .spyOn(AggregateChain.prototype, 'inspectReleaseWork')
    .mockImplementation(
      async function (this: AggregateChain, version, registrationId) {
        const reply = await inspect.call(this, version, registrationId);
        inspected.push(registrationId);
        if (registrationId === first.registrationId) await firstReply.promise;
        if (registrationId === second.registrationId) await secondReply.promise;
        if (registrationId === third.registrationId && loseThirdReply) {
          loseThirdReply = false;
          throw new Error(
            'AggregateChain disconnected before its inspection reply',
          );
        }
        return reply;
      },
    );

  const retirement = catalog.retireRelease(release);
  try {
    await expect.poll(() => inspected).toEqual([first.registrationId]);
    expect((await catalog.registerReleaseUse(second)).result._tag).toBe(
      'Success',
    );
    firstReply.resolve();
    await expect
      .poll(() => inspected)
      .toEqual([first.registrationId, second.registrationId]);
    expect((await catalog.registerReleaseUse(third)).result._tag).toBe(
      'Success',
    );
    secondReply.resolve();
    expect((await retirement).result).toEqual({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release,
        blockers: [{ ...third, status: 'unreachable' }],
      },
    });
  } finally {
    firstReply.resolve();
    secondReply.resolve();
  }
  await evictDurableObject(catalog);
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  expect(inspected).toEqual([
    first.registrationId,
    second.registrationId,
    third.registrationId,
    third.registrationId,
  ]);
});

it('requires an idle Chain inspection to release a Chain registration', async () => {
  const catalog = await openCatalog();
  const release = dispatcher;
  const repoName = `sc_${systemId}/dispatcher`;
  const registration = {
    release,
    repoType: 'ServiceChain',
    repoName,
    durableObjectId: env.SERVICE_CHAIN.idFromName(repoName).toString(),
    registrationId: crypto.randomUUID(),
  } as const;
  expect((await catalog.registerReleaseUse(registration)).result._tag).toBe(
    'Success',
  );
  expect((await catalog.releaseReleaseUse(registration)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'release-use-registration-invalid' },
  });

  await evictDurableObject(catalog);
  using inspect = vi.spyOn(ServiceChain.prototype, 'inspectReleaseWork');
  expect((await catalog.reconcileReleaseUse(release)).result).toEqual({
    _tag: 'Success',
    success: [],
  });
  expect(inspect).toHaveBeenCalledWith(
    release.serviceVersion,
    registration.registrationId,
  );
  expect((await catalog.reconcileReleaseUse(release)).result).toEqual({
    _tag: 'Success',
    success: [],
  });
  expect(inspect).toHaveBeenCalledTimes(1);
});

it('dispatches the PartyServer Actor alarm once after schema and activation', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (
      await systemRepo.registerSystemSpec({
        spec: makeSystemSpec({ system }),
      })
    ).result._tag,
  ).toBe('Success');

  const partyEvents: string[] = [];
  const partyActivation = ServiceActorChain.prototype.onRepoStartup;
  vi.spyOn(ServiceActorChain.prototype, 'onRepoStartup').mockImplementation(
    function (this: ServiceActorChain) {
      return Effect.sync(() => {
        expect(
          this.db.select().from(this.schema.connectionLocks).all(),
        ).toEqual([]);
        partyEvents.push('activation');
      }).pipe(Effect.andThen(partyActivation.call(this)));
    },
  );
  const partyStart = ServiceActorChain.prototype.onStart;
  vi.spyOn(ServiceActorChain.prototype, 'onStart').mockImplementation(
    function (this: ServiceActorChain, props) {
      expect(partyEvents).toEqual(['activation']);
      partyEvents.push('start');
      return partyStart.call(this, props);
    },
  );
  const partyAlarm = ServiceActorChain.prototype.onAlarm;
  vi.spyOn(ServiceActorChain.prototype, 'onAlarm').mockImplementation(
    async function (this: ServiceActorChain) {
      expect(partyEvents).toEqual(['activation', 'start']);
      partyEvents.push('alarm');
      await partyAlarm.call(this);
    },
  );
  const chainName = Effect.runSync(
    serviceActorChainNameUtils.makeName({
      systemId,
      serviceName: 'reservations',
      actorName: 'operator',
      identity: { userId: 'alice' },
    }),
  );
  const chain = env.SERVICE_ACTOR_CHAIN.getByName(chainName);
  await runInDurableObject(chain, (_, { storage }) =>
    storage.setAlarm(Date.now() + 60_000),
  );
  expect(partyEvents).toEqual([]);
  expect(await runDurableObjectAlarm(chain)).toBe(true);
  expect((await chain.awaitStartup()).result._tag).toBe('Success');
  expect(partyEvents).toEqual(['activation', 'start', 'alarm']);

  expect(
    (
      await systemRepo.getRepoRegistrations({
        repoType: 'ServiceActorChain',
      })
    ).result,
  ).toEqual({
    _tag: 'Success',
    success: expect.arrayContaining([
      {
        repoType: 'ServiceActorChain',
        repoName: chainName,
        tableNames: [
          'commands',
          'exposedCommands',
          'commandResolutions',
          'resolutionPositions',
          'historyHeads',
          'connectionLocks',
        ],
      },
    ]),
  });
});

// Leave the registration current so only inspection of the physical Repo
// can detect the tables absent from the previous layout.
const missingSelectionQueue = {
  change:
    'DROP TABLE pendingChanges; DROP TABLE subscriptions; DROP TABLE selections',
  conflict:
    /Database tables differ from their declaration: expected .*pendingChanges.*selections.*subscriptions.*found /,
};
const missingAssignments = {
  change: 'DROP TABLE selectionAssignments',
  conflict:
    /Database tables differ from their declaration: expected .*selectionAssignments.*found /,
};
const missingSelectionPredecessor = {
  change:
    'ALTER TABLE selectionAssignments RENAME COLUMN predecessorCommandId TO previousStart',
  conflict: /column "predecessorCommandId" differs/,
};
const physicalLayouts = [
  {
    test: it,
    layout: 'AggregateActorChain versioned history',
    binding: 'AGGREGATE_ACTOR_CHAIN',
    name: `aac_${systemId}/acc_layout/account/viewer/{"userId":"alice"}`,
    Repo: AggregateActorChain,
    change: 'DROP TABLE historyHeads',
    conflict:
      /Database tables differ from their declaration: expected .*historyHeads.*found /,
  },
  {
    test: it,
    layout: 'ServiceActorExposedArchive version pair',
    binding: 'SERVICE_ACTOR_EXPOSED_ARCHIVE',
    name: `sava_${systemId}/reservations/1/operator/1/{"userId":"alice"}/1`,
    Repo: ServiceActorExposedArchive,
    change:
      'ALTER TABLE exposedCommands RENAME COLUMN ownerVersion TO previousVersion',
    conflict: /column "ownerVersion" differs/,
  },
  {
    test: aggregateTest,
    layout: 'AggregateVersionArchive Node push lookup',
    binding: 'AGGREGATE_VERSION_ARCHIVE',
    name: `ava_${systemId}/acc_layout/account/1/1`,
    Repo: AggregateVersionArchive,
    change: 'DROP TABLE nodePushes',
    conflict:
      /Database tables differ from their declaration: expected applied_migrations, commands, nodePushes, found /,
  },
  {
    test: aggregateTest,
    layout: 'AggregateVersionArchive outcome tuple',
    binding: 'AGGREGATE_VERSION_ARCHIVE',
    name: `ava_${systemId}/acc_layout/account/1/1`,
    Repo: AggregateVersionArchive,
    change: 'ALTER TABLE commands RENAME COLUMN disposition TO outcome',
    conflict: /column "disposition" differs/,
  },
  {
    test: serviceTest,
    layout: 'ServiceVersionArchive outcome tuple',
    binding: 'SERVICE_VERSION_ARCHIVE',
    name: `sva_${systemId}/reservations/1/1`,
    Repo: ServiceVersionArchive,
    change: 'ALTER TABLE commands RENAME COLUMN disposition TO outcome',
    conflict: /column "disposition" differs/,
  },
  {
    test: aggregateTest,
    layout: 'AggregateVersionRepo publication outcome tuple',
    binding: 'AGGREGATE_VERSION_REPO',
    name: `avr_${systemId}/acc_layout/account/1`,
    Repo: AggregateVersionRepo,
    change:
      'ALTER TABLE aggregateVersionChainOutbox RENAME COLUMN disposition TO outcome',
    conflict: /column "disposition" differs/,
  },
  {
    test: serviceTest,
    layout: 'ServiceVersionRepo publication outcome tuple',
    binding: 'SERVICE_VERSION_REPO',
    name: `svr_${systemId}/reservations/1`,
    Repo: ServiceVersionRepo,
    change:
      'ALTER TABLE serviceVersionChainOutbox RENAME COLUMN disposition TO outcome',
    conflict: /column "disposition" differs/,
  },
  {
    test: aggregateTest,
    layout: 'AggregateVersionChain Node push directory',
    binding: 'AGGREGATE_VERSION_CHAIN',
    name: `avc_${systemId}/acc_layout/account/1`,
    Repo: AggregateVersionChain,
    change: 'DROP TABLE nodePushArchives',
    conflict:
      /Database tables differ from their declaration: expected actorVersionRepoFanoutSubscribers, .*historyHead, nodePushArchives, retiredAgentSubscriptions, found /,
  },
  {
    test: aggregateTest,
    layout: 'AggregateActorVersionRepo live selection index',
    binding: 'AGGREGATE_ACTOR_VERSION_REPO',
    name: `aavr_${systemId}/acc_layout/account/1/viewer/1/{"userId":"alice"}`,
    Repo: AggregateActorVersionRepo,
    change: 'DROP INDEX resource_change_live',
    conflict: /declared index is missing/,
  },
  {
    test: aggregateTest,
    layout: 'AggregateVersionChain Actor subscribers',
    binding: 'AGGREGATE_VERSION_CHAIN',
    name: `avc_${systemId}/acc_layout/account/1`,
    Repo: AggregateVersionChain,
    change:
      'ALTER TABLE actorVersionRepoFanoutSubscribers RENAME TO actorVersionChainFanoutSubscribers',
    conflict:
      /Database tables differ from their declaration: expected .*actorVersionRepoFanoutSubscribers.*found .*actorVersionChainFanoutSubscribers/,
  },
  {
    test: aggregateTest,
    layout: 'AggregateVersionRepo pinned selection baseline',
    binding: 'AGGREGATE_VERSION_REPO',
    name: `avr_${systemId}/acc_layout/account/1`,
    Repo: AggregateVersionRepo,
    change: 'DROP TABLE pendingBaselines',
    conflict:
      /Database tables differ from their declaration: expected .*pendingBaselines.*found /,
  },
  {
    test: serviceTest,
    layout: 'ServiceVersionRepo pinned selection baseline',
    binding: 'SERVICE_VERSION_REPO',
    name: `svr_${systemId}/reservations/1`,
    Repo: ServiceVersionRepo,
    change: 'DROP TABLE pendingBaselines',
    conflict:
      /Database tables differ from their declaration: expected .*pendingBaselines.*found /,
  },
  {
    test: serviceTest,
    layout: 'ServiceVersionRepo selection queue',
    binding: 'SERVICE_VERSION_REPO',
    name: `svr_${systemId}/reservations/1`,
    Repo: ServiceVersionRepo,
    ...missingSelectionQueue,
  },
  {
    test: it,
    layout: 'AggregateChain command origin',
    binding: 'AGGREGATE_CHAIN',
    name: `ac_${systemId}/acc_layout/account`,
    Repo: AggregateChain,
    change: 'ALTER TABLE commands RENAME COLUMN origin TO previousOrigin',
    conflict: /column "origin" differs/,
  },
  {
    test: it,
    layout: 'AggregateChain outcome tuple',
    preflightOnly: true,
    binding: 'AGGREGATE_CHAIN',
    name: `ac_${systemId}/acc_layout/account`,
    Repo: AggregateChain,
    change: 'ALTER TABLE commands RENAME COLUMN disposition TO outcome',
    conflict: /column "disposition" differs/,
  },
  {
    test: it,
    layout: 'ServiceChain outcome tuple',
    preflightOnly: true,
    binding: 'SERVICE_CHAIN',
    name: `sc_${systemId}/dispatcher`,
    Repo: ServiceChain,
    change: 'ALTER TABLE commands RENAME COLUMN disposition TO outcome',
    conflict: /column "disposition" differs/,
  },
  {
    test: it,
    layout: 'AggregateChain assignments',
    binding: 'AGGREGATE_CHAIN',
    name: `ac_${systemId}/acc_layout/account`,
    Repo: AggregateChain,
    ...missingAssignments,
  },
  {
    test: it,
    layout: 'AggregateChain selection predecessors',
    preflightOnly: true,
    binding: 'AGGREGATE_CHAIN',
    name: `ac_${systemId}/acc_layout/account`,
    Repo: AggregateChain,
    ...missingSelectionPredecessor,
  },
  {
    test: it,
    layout: 'ServiceChain command origin',
    binding: 'SERVICE_CHAIN',
    name: `sc_${systemId}/dispatcher`,
    Repo: ServiceChain,
    change: 'ALTER TABLE commands RENAME COLUMN origin TO previousOrigin',
    conflict: /column "origin" differs/,
  },
  {
    test: it,
    layout: 'ServiceChain assignments',
    binding: 'SERVICE_CHAIN',
    name: `sc_${systemId}/dispatcher`,
    Repo: ServiceChain,
    ...missingAssignments,
  },
  {
    test: it,
    layout: 'ServiceChain selection predecessors',
    preflightOnly: true,
    binding: 'SERVICE_CHAIN',
    name: `sc_${systemId}/dispatcher`,
    Repo: ServiceChain,
    ...missingSelectionPredecessor,
  },
  {
    test: it,
    layout: 'ServiceChain migration ledger',
    binding: 'SERVICE_CHAIN',
    name: `sc_${systemId}/dispatcher`,
    Repo: ServiceChain,
    change:
      "UPDATE applied_migrations SET definitionChecksum = 'changed' WHERE migrationId = 0",
    conflict: /Stored migration 0 differs from the immutable supported history/,
  },
  {
    test: serviceTest,
    layout: 'ServiceVersionArchive evaluation access',
    conflict: /column "actorAccess" differs/,
    binding: 'SERVICE_VERSION_ARCHIVE',
    name: `sva_${systemId}/reservations/1/1`,
    Repo: ServiceVersionArchive,
    change: 'ALTER TABLE commands RENAME COLUMN actorAccess TO previousAccess',
  },
  {
    test: serviceTest,
    layout: 'ServiceVersionChain subscriber cursors',
    conflict: /column "identityKey" differs/,
    binding: 'SERVICE_VERSION_CHAIN',
    name: `svc_${systemId}/reservations/1`,
    Repo: ServiceVersionChain,
    change:
      'ALTER TABLE actorVersionRepoFanoutSubscribers RENAME COLUMN identityKey TO userId',
  },
] as const;

for (const fixture of physicalLayouts) {
  const { test, layout, binding, name, Repo, change, conflict } = fixture;
  test(`checks physical ${layout} before registration or startup`, async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect(
      (await catalog.registerSystemSpec({ spec: catalogSpec })).result._tag,
    ).toBe('Success');
    // Finish owner initialization and hold the child's own recovery alarm
    // outside the inspection window, including the cold open after eviction.
    expect((await catalog.initialize()).result._tag).toBe('Success');
    const repo = env[binding].getByName(name);
    await repo.awaitStartup();
    await runInDurableObject(repo, (_, { storage }) =>
      storage.setAlarm(Date.now() + 60_000),
    );
    await evictDurableObject(repo);
    const startup = vi.spyOn(Repo.prototype, 'onRepoStartup');
    expect((await catalog.preflightDeployment(catalogSpec)).result._tag).toBe(
      'Success',
    );
    expect(startup).not.toHaveBeenCalled();
    if ('preflightOnly' in fixture) {
      // Reuse a serving instance so an unrelated activation cannot race the
      // deliberately corrupted layout while the candidate is being rejected.
      // The cold startup can arm a new alarm during enrollment. Keep that
      // alarm outside the inspection window as well as the pre-eviction one.
      const holdUntil = Date.now() + 60_000;
      await runInDurableObject(repo, async (_, { storage }) => {
        const setAlarm = storage.setAlarm.bind(storage);
        vi.spyOn(storage, 'setAlarm').mockImplementation(when =>
          setAlarm(Math.max(Number(when), holdUntil)),
        );
        await setAlarm(holdUntil);
      });
      await repo.awaitStartup();
      await runInDurableObject(repo, async (_, { storage }) => {
        expect(await storage.getAlarm()).toBeGreaterThanOrEqual(holdUntil);
      });
      startup.mockClear();
    }
    const readCatalog = () =>
      Promise.all(
        ['acceptedSystemSpecs', 'currentSystemSpec', 'repos', 'aggregates'].map(
          async tableName => {
            const { result } = await catalog.getRepoTableRows({ tableName });
            if (result._tag === 'Failure') throw result.failure;
            return result.success.rows;
          },
        ),
      );
    const catalogBefore = await readCatalog();
    const before = await runInDurableObject(repo, (_, { storage }) => {
      storage.sql.exec(change);
      return readRepoStorage(storage);
    });
    const refusal = {
      _tag: 'Failure',
      failure: {
        code: 'system-worker-storage-layout-incompatible',
        message: expect.stringMatching(conflict),
      },
    };
    expect(
      (await catalog.preflightDeployment(catalogSpec)).result,
    ).toMatchObject(refusal);
    expect(
      (await catalog.registerSystemSpec({ spec: emptySpec })).result,
    ).toMatchObject(refusal);
    expect(await catalog.hasAcceptedSystemSpec(emptySpec.hash)).toBe(false);
    expect(await readCatalog()).toEqual(catalogBefore);
    expect((await catalog.getAcceptedSystemSpec()).result).toEqual({
      _tag: 'Success',
      success: catalogSpec,
    });
    if ('preflightOnly' in fixture) {
      // Inspect the physical mismatch without starting the incompatible fixture:
      // a failed Durable Object startup closes its input gate in Workerd.
      expect(
        await runInDurableObject(repo, (_, { storage }) =>
          readRepoStorage(storage),
        ),
      ).toEqual(before);
      expect(startup).not.toHaveBeenCalled();
      return;
    }
    await runInDurableObject(repo, async (instance, state) => {
      if (!(instance instanceof Repo)) {
        expect.fail(`Unexpected Repo for ${name}`);
      }
      expect(readRepoStorage(state.storage)).toEqual(before);
      const registerRepo = vi.fn(async () => ({
        result: { _tag: 'Success', success: undefined },
        telemetry: emptyTelemetryBatch(),
      }));
      const hosted = { ...env };
      Reflect.set(hosted, 'ZEROSPIN_HOSTED_REGISTRATION', {
        getInstanceSystemId: async () => systemId,
        registerRepo,
      });
      vi.spyOn(state, 'blockConcurrencyWhile').mockImplementation(callback =>
        callback(),
      );
      vi.spyOn(console, 'error').mockImplementation(() => {});
      await withEnv(hosted, async () => {
        await expect(instance.awaitStartup()).rejects.toThrow(conflict);
      });
      expect(registerRepo).not.toHaveBeenCalled();
      expect(startup).not.toHaveBeenCalled();
      expect(readRepoStorage(state.storage)).toEqual(before);
    });
    // The serving release can still execute on an unaffected instance.
    const aggregate = { aggregateName: 'account', aggregateId: 'acc_serving' };
    const chain = Effect.runSync(
      AggregateChain.getRepo({ key: { systemId, ...aggregate } }),
    );
    const executed = await chain.executeDirectCommand({
      command: {
        ...aggregate,
        aggregateVersion: 1,
        origin: 'direct',
        commandName: 'receiveCommand',
        contractVersion: 1,
        payload: '{}',
      },
    });
    expect(executed.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
  });
}

function readPreflightState(storage: DurableObjectStorage) {
  const { sql } = storage;
  return {
    ...readRepoStorage(storage),
    specs: sql.exec('SELECT * FROM acceptedSystemSpecs').toArray(),
    current: sql.exec('SELECT * FROM currentSystemSpec').toArray(),
    registrations: sql.exec('SELECT * FROM repos').toArray(),
    aggregates: sql.exec('SELECT * FROM aggregates').toArray(),
  };
}

const previousSystemWorkerStorageLayout =
  'aggregate-recovery-v2-flat-outcome-v1-selection-v1-continuation-v1-origin-v1-private-subscription-v2-resolution-v2-outcome-columns-v1';

it.each([
  [
    ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY,
    'aggregate-history-storage-incompatible',
  ],
  [AGGREGATE_BRANCH_STORAGE_KEY, 'aggregate-branch-storage-reset-required'],
  [SERVICE_BRANCH_STORAGE_KEY, 'service-branch-storage-reset-required'],
  [
    ORDINARY_CONTINUATION_STORAGE_KEY,
    'recorded-command-storage-reset-required',
  ],
  [
    SYSTEM_WORKER_STORAGE_LAYOUT_KEY,
    'system-worker-storage-layout-incompatible',
  ],
  [
    USER_BOUND_ACTOR_STORAGE_KEY,
    'actor-user-projection-storage-reset-required',
  ],
])(
  'refuses a pre-adoption catalog lacking %s before accepting a SystemSpec even with no child registrations',
  async (storageKey, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const api = new SystemApi(systemId);
    const repo = exports.SystemRepo.getByName('system');
    const request: Parameters<SystemApi['acceptSystemSpec']>[0] = {
      args: [],
      traceContext: null,
    };
    // Keep owner initialization from racing the expected cold-start refusal.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    expect((await api.acceptSystemSpec(request)).result._tag).toBe('Success');
    clock.mockRestore();

    const spec = catalogSpec;
    await runInDurableObject(repo, async (incumbent, state) => {
      const { storage } = state;
      expect(storage.sql.exec('SELECT * FROM repos').toArray()).toEqual([]);
      storage.kv.delete(storageKey);
      if (storageKey === SYSTEM_WORKER_STORAGE_LAYOUT_KEY) {
        storage.kv.put(storageKey, previousSystemWorkerStorageLayout);
      }
      if (storageKey === AGGREGATE_BRANCH_STORAGE_KEY) {
        storage.kv.put('aggregate-branch-resource-paging', true);
      }

      if (storageKey === ORDINARY_CONTINUATION_STORAGE_KEY) {
        storage.kv.put('command-continuation-source', true);
      }
      const before = readPreflightState(storage);
      const bootstrap = new SystemRepo(state, {
        ...env,
        ZEROSPIN_DEPLOYMENT_BOOTSTRAP: true,
      });
      expect((await bootstrap.preflightDeployment(spec)).result).toMatchObject({
        _tag: 'Failure',
        failure: {
          code,
          ...(storageKey === SYSTEM_WORKER_STORAGE_LAYOUT_KEY && {
            message: expect.stringContaining(
              `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. SystemRepo reported ${previousSystemWorkerStorageLayout}.`,
            ),
          }),
        },
      });
      expect(() => new SystemRepo(state, env)).toThrow(code);
      expect(await incumbent.hasAcceptedSystemSpec(spec.hash)).toBe(true);
      expect(readPreflightState(storage)).toEqual(before);
      const aggregate = {
        aggregateName: 'account',
        aggregateId: 'still-serving',
      };
      expect((await incumbent.registerAggregate(aggregate)).result._tag).toBe(
        'Success',
      );
      expect((await incumbent.hasAggregate(aggregate)).result).toEqual({
        _tag: 'Success',
        success: true,
      });
    });

    const refusal = { _tag: 'Failure', failure: { code } };
    expect((await api.acceptSystemSpec(request)).result).toMatchObject(refusal);
    await evictDurableObject(repo);
    expect((await api.acceptSystemSpec(request)).result).toMatchObject(refusal);
  },
);

it.each([
  [
    USER_BOUND_ACTOR_STORAGE_KEY,
    'actor-user-projection-storage-reset-required',
  ],
  [
    ORDINARY_CONTINUATION_STORAGE_KEY,
    'recorded-command-storage-reset-required',
  ],
  [
    ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY,
    'aggregate-history-storage-incompatible',
  ],
  [AGGREGATE_BRANCH_STORAGE_KEY, 'aggregate-branch-storage-reset-required'],
  [SERVICE_BRANCH_STORAGE_KEY, 'service-branch-storage-reset-required'],
  [
    SYSTEM_WORKER_STORAGE_LAYOUT_KEY,
    'system-worker-storage-layout-incompatible',
  ],
])(
  'rechecks %s under the write guard before the first Chain opens',
  async (storageKey, code) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const repo = await openCatalog();
    clock.mockRestore();
    const api = new SystemApi(systemId);
    const aggregate = { aggregateName: 'account', aggregateId: 'acc_first' };
    expect((await repo.registerAggregate(aggregate)).result._tag).toBe(
      'Success',
    );
    const before = await runInDurableObject(repo, (_, { storage }) =>
      readPreflightState(storage),
    );
    expect(before.registrations).toEqual([]);
    expect(
      (
        await api.preflightDeployment({
          args: [{ systemSpec: emptySpec }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT },
    });

    await runInDurableObject(repo, async (instance, state) => {
      expect(readPreflightState(state.storage)).toEqual(before);
      const guard = state.blockConcurrencyWhile.bind(state);
      let changed: ReturnType<typeof readPreflightState> | undefined;
      vi.spyOn(state, 'blockConcurrencyWhile').mockImplementationOnce(
        callback => {
          state.storage.kv.delete(storageKey);
          if (storageKey === SYSTEM_WORKER_STORAGE_LAYOUT_KEY) {
            state.storage.kv.put(storageKey, 'aggregate-recovery-v2');
          }
          changed = readPreflightState(state.storage);
          return guard(callback);
        },
      );
      expect(
        (await instance.registerSystemSpec({ spec: emptySpec })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
      expect(readPreflightState(state.storage)).toEqual(changed);
    });

    expect((await repo.getAcceptedSystemSpec()).result).toEqual({
      _tag: 'Success',
      success: catalogSpec,
    });
    const chain = Effect.runSync(
      AggregateChain.getRepo({ key: { systemId, ...aggregate } }),
    );
    const executed = await chain.executeDirectCommand({
      command: {
        ...aggregate,
        aggregateVersion: 1,
        origin: 'direct',
        commandName: 'receiveCommand',
        contractVersion: 1,
        payload: '{}',
      },
    });
    expect(executed.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
  },
);

const addColumn = {
  id: 1,
  name: 'add column',
  sql: ['ALTER TABLE repos ADD COLUMN added TEXT'],
};
const sourceTables = systemRepoDbConfig.definition.provisioning;

it.each([
  {
    fault: 'missing source',
    migrations: [addColumn],
    message: 'Migration 1 must declare the supported source tables',
  },
  {
    fault: 'second migration that still expects the original tables',
    migrations: [
      { ...addColumn, sourceTables },
      {
        id: 2,
        name: 'remove column',
        sourceTables,
        sql: ['ALTER TABLE repos DROP COLUMN added'],
      },
    ],
    message:
      'Cannot verify the source of migration 2 before applying migration 1',
  },
])(
  'refuses a $fault before applying the first migration',
  async ({ migrations, message }) => {
    const repo = await openCatalog(emptySpec);
    await runInDurableObject(repo, async (instance, ctx) => {
      const before = readPreflightState(ctx.storage);
      const activation = {
        ctx,
        db: instance.db,
        dbConfig: systemRepoDbConfig,
        isBootstrapped: false,
        migrations,
      };
      const refusal = {
        _tag: 'Failure',
        failure: { code: 'migratable-do-repo-migrations-invalid', message },
      };
      const checked = await config.managedRuntime.runPromise(
        preflightRepoStorage(activation).pipe(Effect.result),
      );
      expect(checked).toMatchObject(refusal);
      expect(readPreflightState(ctx.storage)).toEqual(before);
      const started = await config.managedRuntime.runPromise(
        initializeMigratableSchema(activation).pipe(Effect.result),
      );
      expect(started).toMatchObject(refusal);
      expect(readPreflightState(ctx.storage)).toEqual(before);
    });
  },
);

it('applies a single migration after read-only preflight and skips it on reopen', async () => {
  const repo = await openCatalog(emptySpec);
  await runInDurableObject(repo, async (instance, ctx) => {
    const before = readPreflightState(ctx.storage);
    const activation = {
      ctx,
      db: instance.db,
      dbConfig: systemRepoDbConfig,
      isBootstrapped: false,
      migrations: [
        {
          id: 1,
          name: 'temporary column',
          sourceTables,
          sql: [...addColumn.sql, 'ALTER TABLE repos DROP COLUMN added'],
        },
      ],
    };
    await config.managedRuntime.runPromise(preflightRepoStorage(activation));
    expect(readPreflightState(ctx.storage)).toEqual(before);
    await config.managedRuntime.runPromise(
      initializeMigratableSchema(activation),
    );
    const after = readPreflightState(ctx.storage);
    expect(after.migrations).toEqual([
      ...before.migrations,
      expect.objectContaining({ migrationId: 1 }),
    ]);
    await config.managedRuntime.runPromise(
      initializeMigratableSchema(activation),
    );
    expect(readPreflightState(ctx.storage)).toEqual(after);
  });
});

it('checks the reviewed pins under the write guard even if the new catalog is compatible', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  const repo = await openCatalog(catalogSpec);
  clock.mockRestore();
  await runInDurableObject(repo, async (instance, state) => {
    const request = {
      spec: emptySpec,
      reviewed: {
        systemId,
        incumbentSpecHash: catalogSpec.hash,
        acceptedOwnerReleases: [],
      },
    };
    const guard = state.blockConcurrencyWhile.bind(state);
    let changed: ReturnType<typeof readPreflightState> | undefined;
    vi.spyOn(state, 'blockConcurrencyWhile').mockImplementationOnce(
      callback => {
        state.storage.sql.exec(
          'UPDATE acceptedSystemSpecs SET ownerReleases = ? WHERE hash = ?',
          JSON.stringify([{ ...workerPin, systemId }]),
          catalogSpec.hash,
        );
        changed = readPreflightState(state.storage);
        return guard(callback);
      },
    );
    expect((await instance.registerSystemSpec(request)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'zerospin-deployment-changed' },
    });
    expect(readPreflightState(state.storage)).toEqual(changed);
  });
});

it('refuses key-value data added after reviewing an empty Chain before provisioning', async () => {
  const chain = Effect.runSync(
    ServiceChain.getRepo({ key: { systemId, serviceName: 'dispatcher' } }),
  );
  expect((await chain.preflightStorage()).result._tag).toBe('Success');
  await runInDurableObject(chain, async (instance, ctx) => {
    const { storage } = ctx;
    const schema = () =>
      storage.sql.exec('SELECT sql FROM sqlite_schema ORDER BY name').toArray();
    storage.kv.put('retained', true);
    const before = schema();
    const result = await Effect.runPromise(
      initializeMigratableSchema({
        ctx,
        db: instance.db,
        dbConfig: instance.dbConfig,
        isBootstrapped: false,
        migrations: [],
      }).pipe(Effect.result),
    );
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'migratable-do-repo-storage-reset-required' },
    });
    expect(schema()).toEqual(before);
    expect(Array.from(storage.kv.list())).toEqual([['retained', true]]);
  });
});

it('requires branch checkpoints for a registered Aggregate before its first Chain', async () => {
  const repo = await openCatalog(emptySpec);
  await runInDurableObject(repo, async (instance, { storage }) => {
    await instance.registerAggregate({
      aggregateName: 'account',
      aggregateId: 'acc_first',
    });
    storage.kv.delete(AGGREGATE_BRANCH_STORAGE_KEY);
    const before = readPreflightState(storage);
    expect(
      (await instance.preflightDeployment(catalogSpec)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-branch-storage-reset-required' },
    });
    expect(readPreflightState(storage)).toEqual(before);
  });
});

it.each(['registered Aggregate', 'retained Actor archive'])(
  'refuses the previous Actor layout for a %s without an accepted owner declaration',
  async retained => {
    const repo = await openCatalog(emptySpec);
    await runInDurableObject(repo, async (instance, { storage }) => {
      if (retained === 'registered Aggregate') {
        await instance.registerAggregate({
          aggregateName: 'account',
          aggregateId: 'acc_first',
        });
      } else {
        storage.sql.exec(
          'INSERT INTO repos(repoType, repoName, tableNames) VALUES (?, ?, ?)',
          'ServiceActorExposedArchive',
          Effect.runSync(
            serviceActorArchiveNameUtils.makeName({
              systemId,
              serviceName: 'reservations',
              serviceVersion: 1,
              actorName: 'operator',
              actorVersion: 1,
              identity: { userId: 'alice' },
              firstServiceIndex: 1,
            }),
          ),
          JSON.stringify(['exposedCommands', 'commandResolutions']),
        );
      }
      expect(
        (await instance.preflightDeployment(catalogSpec)).result._tag,
      ).toBe('Success');
      storage.kv.put(
        SYSTEM_WORKER_STORAGE_LAYOUT_KEY,
        'actor-execution-access-v1',
      );
      const before = readPreflightState(storage);
      expect(
        (await instance.preflightDeployment(catalogSpec)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: {
          code: 'system-worker-storage-layout-incompatible',
          message: expect.stringContaining(
            'SystemRepo reported actor-execution-access-v1',
          ),
        },
      });
      expect(readPreflightState(storage)).toEqual(before);
    });
  },
);

it.each([
  ['authorize', { authorize: { aggregateApis: {} } }],
  ['Actor grant', { contracts: {} }],
] as const)(
  'rejects a changed %s declaration before modifying the serving catalog',
  async (_, change) => {
    const api = new SystemApi(systemId);
    const repo = exports.SystemRepo.getByName('system');
    const spec = catalogSpec;
    // Hold the initialization alarm outside the read-only measurement.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    clock.mockRestore();
    const candidate = { ...structuredClone(spec) };
    const viewer = candidate.aggregates.account?.actorVersions.viewer?.[1];
    if (!viewer) expect.fail('Missing account viewer');
    Object.assign(viewer, change);
    candidate.hash = hashSystemSpec(candidate);

    const before = await runInDurableObject(repo, (_, { storage }) =>
      readPreflightState(storage),
    );
    const { result } = await api.preflightDeployment({
      args: [{ systemSpec: candidate }],
      traceContext: null,
    });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'system-spec-version-mismatch',
        message: expect.stringContaining(
          `["aggregate","account","actor","viewer","1"] differ from accepted SystemSpec ${spec.hash}`,
        ),
      },
    });
    await runInDurableObject(repo, async (_, state) => {
      const bootstrap = new SystemRepo(state, {
        ...env,
        ZEROSPIN_DEPLOYMENT_BOOTSTRAP: true,
      });
      const startup = vi.spyOn(bootstrap, 'onRepoStartup');
      expect(
        (await bootstrap.registerSystemSpec({ spec: candidate })).result,
      ).toEqual(result);
      expect(startup).not.toHaveBeenCalled();
      expect(readPreflightState(state.storage)).toEqual(before);
    });
    expect((await repo.getAcceptedSystemSpec()).result).toEqual({
      _tag: 'Success',
      success: spec,
    });
  },
);

const accessOwners = {
  aggregates: {
    account: { releases: { 1: memberAccountV1 } },
    directory: { releases: { 1: directory } },
  },
  services: { reservations: { releases: { 1: readerReservationsV1 } } },
};
const accessCatalog = makeSystemSpec({
  system: makeSystem({ name: system.name, ...accessOwners }),
});
const upgradedAccessCatalog = makeSystemSpec({
  system: makeSystem({
    name: system.name,
    aggregates: {
      ...accessOwners.aggregates,
      account: { releases: { 1: memberAccountV1, 2: memberAccountV2 } },
    },
    services: {
      reservations: {
        releases: { 1: readerReservationsV1, 2: readerReservationsV2 },
      },
    },
  }),
});
const unpinnedAccessCatalog = makeSystemSpec({
  system: makeSystem({
    name: system.name,
    aggregates: { account: { releases: { 1: unpinnedAccountV1 } } },
    services: { reservations: { releases: { 1: unpinnedReservationsV1 } } },
  }),
});
const upgradedUnpinnedCatalog = makeSystemSpec({
  system: makeSystem({
    name: system.name,
    aggregates: {
      account: { releases: { 1: unpinnedAccountV1, 2: unpinnedAccountV2 } },
    },
    services: {
      reservations: {
        releases: { 1: unpinnedReservationsV1, 2: unpinnedReservationsV2 },
      },
    },
  }),
});
const changedAccess = serializeAccessSchema(
  Schema.Struct({ role: Schema.String, canRead: Schema.Boolean }),
);

it.each(
  [
    {
      owner: ['aggregate', 'account', 'actor', 'member'],
      actor: (spec: typeof accessCatalog, version: number) =>
        spec.aggregates.account!.actorVersions.member![version]!,
      release: { aggregateName: 'account', aggregateVersion: 1 },
    },
    {
      owner: ['service', 'reservations', 'actor', 'reader'],
      actor: (spec: typeof accessCatalog, version: number) =>
        spec.services.reservations!.actorVersions.reader![version]!,
      release: { serviceName: 'reservations', serviceVersion: 1 },
    },
  ].flatMap(row => [false, true].map(pinned => ({ ...row, pinned }))),
)(
  'rejects same-version $owner access schema drift with pinned APIs = $pinned',
  async ({ owner, actor, release, pinned }) => {
    const spec = pinned ? accessCatalog : unpinnedAccessCatalog;
    const current = actor(spec, 1);
    expect(current.accessSchema).toBeDefined();
    expect(current.authorize?.aggregateApis.directory !== undefined).toBe(
      pinned,
    );
    const candidate = { ...structuredClone(spec) };
    Object.assign(actor(candidate, 1), { accessSchema: changedAccess });
    candidate.hash = hashSystemSpec(candidate);

    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const repo = await openCatalog(spec);
    clock.mockRestore();
    const before = await runInDurableObject(repo, (_, { storage }) =>
      readPreflightState(storage),
    );
    const { result } = await repo.preflightDeployment(candidate);
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'system-spec-version-mismatch',
        message: expect.stringContaining(JSON.stringify([...owner, '1'])),
      },
    });
    await runInDurableObject(repo, async (_, state) => {
      const bootstrap = new SystemRepo(state, {
        ...env,
        ZEROSPIN_DEPLOYMENT_BOOTSTRAP: true,
      });
      const startup = vi.spyOn(bootstrap, 'onRepoStartup');
      expect(
        (await bootstrap.registerSystemSpec({ spec: candidate })).result,
      ).toEqual(result);
      expect(startup).not.toHaveBeenCalled();
      expect(readPreflightState(state.storage)).toEqual(before);
    });
    expect((await repo.getExecutableOwnerSpec(release)).result).toEqual({
      _tag: 'Success',
      success: spec,
    });

    const upgraded = pinned ? upgradedAccessCatalog : upgradedUnpinnedCatalog;
    expect(actor(upgraded, 2).accessSchema).toBeDefined();
    expect((await repo.preflightDeployment(upgraded)).result._tag).toBe(
      'Success',
    );
    expect(
      (await repo.registerSystemSpec({ spec: upgraded })).result._tag,
    ).toBe('Success');
  },
);

it('rechecks access schemas after a concurrent catalog acceptance under the write guard', async () => {
  const candidate = { ...structuredClone(upgradedAccessCatalog) };
  Object.assign(candidate.aggregates.account!.actorVersions.member![2]!, {
    accessSchema: changedAccess,
  });
  candidate.hash = hashSystemSpec(candidate);
  const concurrent = upgradedAccessCatalog;
  const repo = await openCatalog(accessCatalog);
  expect((await repo.preflightDeployment(candidate)).result._tag).toBe(
    'Success',
  );
  await runInDurableObject(repo, async (instance, state) => {
    const guard = state.blockConcurrencyWhile.bind(state);
    let changed: ReturnType<typeof readPreflightState> | undefined;
    vi.spyOn(state, 'blockConcurrencyWhile').mockImplementationOnce(
      callback => {
        state.storage.sql.exec(
          'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
          concurrent.hash,
          JSON.stringify(concurrent),
          '[]',
        );
        changed = readPreflightState(state.storage);
        return guard(callback);
      },
    );
    expect(
      (await instance.registerSystemSpec({ spec: candidate })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
    expect(readPreflightState(state.storage)).toEqual(changed);
  });
});

const emptyStorage = { tables: [], markers: [] };

function readColdStorage(_: unknown, { storage }: DurableObjectState) {
  return {
    tables: storage.sql
      .exec('SELECT name FROM sqlite_schema ORDER BY name')
      .toArray(),
    markers: Array.from(storage.kv.list()),
  };
}

const invalidPosition = {
  parentCommandId: 'cmd_parent',
  operationIndex: -1,
} as const;
const assignment = {
  parentCommandId: 'cmd_parent',
  operationIndex: 0,
  enqueueIndex: 1,
  externalContractName: 'recordReservationWork',
  externalContractVersion: 1,
  payload: {},
} as const;
const invalidInvocation = {
  _tag: 'Failure',
  failure: { code: 'external-invocation-invalid' },
};

aggregateTest(
  'rejects malformed requests before activating a cold AggregateVersionRepo',
  async () => {
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      Effect.runSync(
        aggregateVersionRepoNameUtils.makeName({
          systemId,
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'acc_cold',
        }),
      ),
    );
    await expect(async () => {
      await repo.readReleaseApi('missing', undefined, 'finalized');
    }).rejects.toThrow('Undeclared release read');
    expect(
      (await repo.inspectInvocation(invalidPosition)).result,
    ).toMatchObject(invalidInvocation);
    expect(
      (await repo.enqueueInvocation({ ...assignment, parentAggregateIndex: 0 }))
        .result,
    ).toMatchObject(invalidInvocation);
    const query = await runInDurableObject(repo, instance =>
      instance.executeAggregateQuery({
        modelName: '',
        mode: 'many',
        config: {},
        models: {},
      }),
    );
    expect(query.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-query-execution-failed' },
    });
    expect(await runInDurableObject(repo, readColdStorage)).toEqual(
      emptyStorage,
    );
  },
);

serviceTest(
  'rejects malformed requests before activating a cold ServiceVersionRepo',
  async () => {
    const repo = env.SERVICE_VERSION_REPO.getByName(
      Effect.runSync(
        serviceVersionRepoNameUtils.makeName({
          systemId,
          serviceName: 'reservations',
          serviceVersion: 1,
        }),
      ),
    );
    await expect(async () => {
      await repo.readReleaseApi('missing', undefined);
    }).rejects.toThrow('Undeclared release read');
    expect(
      (await repo.enqueueInvocation({ ...assignment, parentServiceIndex: 0 }))
        .result,
    ).toMatchObject(invalidInvocation);
    expect(
      (await repo.inspectInvocation(invalidPosition)).result,
    ).toMatchObject(invalidInvocation);
    const query = await runInDurableObject(repo, instance =>
      instance.executeServiceQuery({
        modelName: 'undeclared',
        mode: 'many',
        config: {},
        models: {},
      }),
    );
    expect(query.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-query-execution-failed' },
    });
    expect(await runInDurableObject(repo, readColdStorage)).toEqual(
      emptyStorage,
    );
  },
);

it('rejects malformed Aggregate requests before activating a cold Chain', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: { systemId, aggregateName: 'account', aggregateId: 'acc_cold' },
    }),
  );
  const registration = await chain.registerNode(
    // @ts-expect-error A malformed registration must not create storage.
    { nodeId: 'node_cold' },
  );
  expect(registration.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-node-registration-invalid' },
  });
  const page = await chain.admitFromAggregateNode({
    // @ts-expect-error The envelope is valid but the command is incomplete.
    commands: [{ pushIndex: 1 }],
  });
  expect(page.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-chain-command-invalid' },
  });
  expect((await chain.readReplayPage({ afterIndex: -1 })).result).toMatchObject(
    {
      _tag: 'Failure',
      failure: { code: 'fanout-page-invalid' },
    },
  );
  const execution = await chain.executeCommandsThrough(-1);
  expect(execution.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-execution-index-invalid' },
  });
  expect(await runInDurableObject(chain, readColdStorage)).toEqual(
    emptyStorage,
  );
  expect(await runInDurableObject(catalog, readColdStorage)).toEqual(
    emptyStorage,
  );
  await openCatalog();
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 1 })).result,
  ).toEqual(unbound);
  expect(
    (await runInDurableObject(chain, readColdStorage)).tables,
  ).toContainEqual({ name: 'commands' });
});

it('rejects malformed Service requests before activating a cold Chain', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const chain = Effect.runSync(
    ServiceChain.getRepo({
      key: { systemId, serviceName: 'dispatcher' },
    }),
  );
  const registration = await chain.registerNode(
    // @ts-expect-error A malformed registration must not create storage.
    { nodeId: 'node_cold' },
  );
  expect(registration.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-node-registration-invalid' },
  });
  const page = await chain.admitFromServiceNode({
    // @ts-expect-error The envelope is valid but the command is incomplete.
    commands: [{ pushIndex: 1 }],
  });
  expect(page.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-admission-encode-failed' },
  });
  expect(
    (
      await chain.subscribeReplay({
        systemId,
        serviceName: 'dispatcher',
        serviceVersion: 1,
        currentIndex: -1,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fanout-subscriber-index-invalid' },
  });
  const execution = await chain.executeCommandsThrough(-1);
  expect(execution.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-execution-index-invalid' },
  });
  const branch = await chain.readServiceBranchPage({
    serviceVersion: 1,
    cursor: { lastIndex: -1, modelName: 'orders', resourceId: 'order_1' },
  });
  expect(branch.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-branch-cursor-invalid' },
  });
  expect(await runInDurableObject(chain, readColdStorage)).toEqual(
    emptyStorage,
  );
  expect(await runInDurableObject(catalog, readColdStorage)).toEqual(
    emptyStorage,
  );
  await openCatalog();
  expect((await chain.getServiceCommand({ serviceIndex: 1 })).result).toEqual(
    unbound,
  );
  expect(
    (await runInDurableObject(chain, readColdStorage)).tables,
  ).toContainEqual({ name: 'commands' });
});

it('rejects malformed catalog requests before activating a cold SystemRepo', async () => {
  const repo = exports.SystemRepo.getByName('system');
  expect(
    (await repo.acceptServiceBuild({ ...build, buildId: '' })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-build-input-invalid' },
  });
  const malformedRegistrations = [
    { reason: 'malformed SystemSpec hash', systemSpecHash: 'malformed' },
    {
      reason: 'invalid Agent version',
      systemSpecHash: catalogSpec.hash,
      agentInstallation: { agentVersion: 0, serviceVersion: 1 },
    },
    {
      reason: 'ambiguous Agent owner',
      systemSpecHash: catalogSpec.hash,
      agentInstallation: {
        agentVersion: 1,
        serviceVersion: 1,
        aggregateVersion: 1,
      },
    },
  ];
  for (const { reason, ...input } of malformedRegistrations) {
    const reply = await repo.registerRepo({ registration, ...input });
    expect(reply.result, reason).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
  }
  await runInDurableObject(repo, async instance => {
    const missing = await instance.getRepoTableRows({ tableName: 'missing' });
    expect(missing.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'repo-explorer-table-not-found' },
    });
  });
  expect(await runInDurableObject(repo, readColdStorage)).toEqual(emptyStorage);
  await openCatalog();
  expect((await repo.acceptServiceBuild(build)).result).toEqual({
    _tag: 'Success',
    success: build.buildId,
  });
});

it('inspects a cold ordinary SystemRepo without provisioning or activating it', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const startup = vi.spyOn(SystemRepo.prototype, 'onRepoStartup');
  const api = new SystemApi(systemId);
  const { result } = await api.preflightDeployment({
    args: [{ systemSpec: catalogSpec }],
    traceContext: null,
  });
  expect(result._tag).toBe('Success');
  expect(startup).not.toHaveBeenCalled();
  await runInDurableObject(repo, (_, { storage }) => {
    expect(
      storage.sql
        .exec(
          "SELECT name FROM sqlite_schema WHERE name IN ('acceptedSystemSpecs','applied_migrations','repos')",
        )
        .toArray(),
    ).toEqual([]);
    expect(Array.from(storage.kv.list())).toEqual([]);
  });
});

it.each(['compatible', 'incompatible'])(
  'checks %s Actor Chain storage registered after physical inspection before writing the catalog',
  async layout => {
    // Keep the serving catalog's recovery alarm outside the write measurement.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const repo = await openCatalog(emptySpec);
    clock.mockRestore();
    const repoName = `sac_${systemId}/reservations/operator/{"userId":"alice"}`;
    const chain = env.SERVICE_ACTOR_CHAIN.getByName(repoName);
    if (layout === 'incompatible') {
      await runInDurableObject(chain, (_, state) => {
        state.storage.sql.exec('CREATE TABLE commands (previousAccess TEXT)');
      });
    }
    const startup = vi.spyOn(ServiceActorChain.prototype, 'onRepoStartup');
    const inspect = vi.spyOn(ServiceActorChain.prototype, 'preflightStorage');
    await runInDurableObject(repo, async (instance, state) => {
      const guard = state.blockConcurrencyWhile.bind(state);
      let changed: ReturnType<typeof readPreflightState> | undefined;
      vi.spyOn(state, 'blockConcurrencyWhile').mockImplementationOnce(
        callback => {
          state.storage.sql.exec(
            'INSERT INTO repos(repoType, repoName, tableNames) VALUES (?, ?, ?)',
            'ServiceActorChain',
            repoName,
            JSON.stringify(
              Object.values(actorChainDbConfig.schema).map(getTableName),
            ),
          );
          changed = readPreflightState(state.storage);
          return guard(callback);
        },
      );
      const { result } = await instance.registerSystemSpec({
        spec: catalogSpec,
      });
      if (layout === 'compatible') {
        expect(result).toMatchObject({ _tag: 'Success' });
      } else {
        expect(result).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'system-worker-storage-layout-incompatible' },
        });
        expect(readPreflightState(state.storage)).toEqual(changed);
      }
      expect(inspect).toHaveBeenCalledTimes(1);
      expect(startup).not.toHaveBeenCalled();
    });
  },
);

it('attests an unmarked Service-only catalog without changing its Aggregate storage marker', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      services: system.services,
      aggregates: {},
    }),
  });
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
  await runInDurableObject(repo, (_, { storage }) =>
    storage.kv.delete(AGGREGATE_BRANCH_STORAGE_KEY),
  );
  await evictDurableObject(repo);
  expect((await repo.preflightDeployment(spec)).result._tag).toBe('Success');
  await runInDurableObject(repo, (_, { storage }) => {
    expect(storage.kv.get(AGGREGATE_BRANCH_STORAGE_KEY)).toBeUndefined();
  });
});

it.each([
  {
    fault: 'retired Aggregate Actor CommandChain',
    repoType: 'AggregateActorCommandChain',
    name: `aacc_${systemId}/acc_A/account/viewer/{"userId":"alice"}`,
    tables: ['commands'],
  },
  {
    fault: 'retired Service Actor VersionChain',
    repoType: 'ServiceActorVersionChain',
    name: `savc_${systemId}/reservations/1/operator/1/{}`,
    tables: [
      'initialCheckpoint',
      'historyHead',
      'archives',
      'archiveFanoutSubscribers',
      'exposedCommands',
      'commandResolutions',
      'connectionLocks',
    ],
  },
  {
    fault: 'retired Aggregate Actor VersionArchive',
    repoType: 'AggregateActorVersionArchive',
    name: `aava_${systemId}/acc_A/account/1/viewer/1/{}/1`,
    tables: ['exposedCommands', 'commandResolutions'],
  },
  {
    fault: 'Service Actor archive keyed by user instead of full identity',
    repoType: 'ServiceActorExposedArchive',
    name: `sava_${systemId}/reservations/1/operator/1/alice/1`,
    tables: ['exposedCommands', 'commandResolutions'],
  },
  {
    fault: 'missing Aggregate subscriber cursors',
    repoType: 'AggregateVersionChain',
    name: `avc_${systemId}/acc_A/account/1`,
    tables: ['historyHead', 'archives'],
  },
  {
    fault: 'missing Service evaluations',
    repoType: 'ServiceVersionChain',
    name: `svc_${systemId}/reservations/1`,
    tables: ['actorVersionRepoFanoutSubscribers'],
  },
  {
    fault: 'missing private command deliveries',
    repoType: 'AggregateChain',
    name: `ac_${systemId}/acc_A/account`,
    tables: Object.values(aggregateChainDbConfig.schema)
      .map(getTableName)
      .filter(name => name !== 'actorCommandOutbox'),
  },
  {
    fault: 'missing selection assignments',
    repoType: 'AggregateChain',
    name: `ac_${systemId}/acc_A/account`,
    tables: Object.values(aggregateChainDbConfig.schema)
      .map(getTableName)
      .filter(name => name !== 'selectionAssignments'),
  },
  {
    fault: 'missing selection queue',
    repoType: 'ServiceVersionRepo',
    name: `svr_${systemId}/reservations/1`,
    tables: Object.values(serviceVersionRepoDbConfig.schema)
      .map(getTableName)
      .filter(
        name =>
          !['selections', 'subscriptions', 'pendingChanges'].includes(name),
      ),
  },
  {
    fault: 'retired Aggregate class',
    repoType: 'AggregateAgentVersionRepo',
    name: `aagr_${systemId}/account/A/1/expiry/1`,
  },
  {
    fault: 'retired Service class',
    repoType: 'ServiceAgentNodeRepo',
    name: registration.repoName,
  },
  {
    fault: 'versioned name',
    repoType: 'ServiceAgentRepo',
    name: `sanr_${systemId}/reservations/1/expiry/1`,
  },
  {
    fault: 'foreign System',
    repoType: 'AggregateAgentRepo',
    name: 'aanr_other/account/A/expiry',
  },
  {
    fault: 'missing fixed tables',
    repoType: 'ServiceAgentRepo',
    name: registration.repoName,
    tables: [],
  },
])(
  'refuses a stranded registration ($fault) before catalog writes',
  async ({ repoType, name, tables = registration.tableNames }) => {
    const repo = await openCatalog(emptySpec);
    await runInDurableObject(repo, async (instance, { storage }) => {
      expect((await instance.preflightDeployment(emptySpec)).result._tag).toBe(
        'Success',
      );
      storage.sql.exec(
        'INSERT INTO repos(repoType, repoName, tableNames) VALUES (?, ?, ?)',
        repoType,
        name,
        JSON.stringify(tables),
      );
      const before = readPreflightState(storage);
      const refusal = {
        _tag: 'Failure',
        failure: {
          code: 'system-worker-storage-layout-incompatible',
          message: expect.stringContaining(
            `incompatible registration for ${repoType} ${name}`,
          ),
        },
      };
      expect(
        (await instance.preflightDeployment(emptySpec)).result,
      ).toMatchObject(refusal);
      expect(
        (await instance.registerSystemSpec({ spec: emptySpec })).result,
      ).toMatchObject(refusal);
      expect(await instance.hasAcceptedSystemSpec(emptySpec.hash)).toBe(true);
      expect(readPreflightState(storage)).toEqual(before);
    });
  },
);

it('rechecks physical SystemRepo tables after preflight and before catalog acceptance', async () => {
  const repo = await openCatalog(emptySpec);
  await runInDurableObject(repo, async (instance, { storage }) => {
    expect((await instance.preflightDeployment(catalogSpec)).result._tag).toBe(
      'Success',
    );
    storage.sql.exec('ALTER TABLE repos ADD COLUMN unsupported TEXT');
    const before = readPreflightState(storage);
    const refusal = {
      _tag: 'Failure',
      failure: { code: 'db-schema-mismatch' },
    };
    expect(
      (await instance.preflightDeployment(catalogSpec)).result,
    ).toMatchObject(refusal);
    expect(
      (await instance.registerSystemSpec({ spec: catalogSpec })).result,
    ).toMatchObject(refusal);
    expect(await instance.hasAcceptedSystemSpec(emptySpec.hash)).toBe(true);
    expect(readPreflightState(storage)).toEqual(before);
  });
});

it('attests an unmarked catalog with no owners or affected registrations', async () => {
  const repo = await openCatalog(emptySpec);
  await runInDurableObject(repo, async (instance, { storage }) => {
    storage.kv.delete(SYSTEM_WORKER_STORAGE_LAYOUT_KEY);
    expect(await instance.getSystemWorkerStorageLayout()).toBe(
      SYSTEM_WORKER_STORAGE_LAYOUT,
    );
    expect(storage.kv.get(SYSTEM_WORKER_STORAGE_LAYOUT_KEY)).toBeUndefined();
  });
});

const changedDeclaration = structuredClone(catalogSpec);
Object.assign(
  changedDeclaration.services.reservations!.contractVersions
    .createReservation![1]!,
  {
    resultJsonSchema: { type: 'string' },
  },
);
const emptySchedules = structuredClone(catalogSpec);
Object.assign(
  emptySchedules.aggregates['agent-account']!.agentVersions[
    'aggregate-expiry'
  ]![1]!,
  {
    commandSchedules: {},
  },
);
const formerCanonical = structuredClone(catalogSpec);
Object.assign(formerCanonical.aggregates.account!, { canonical: 1 });
const invalidSpec = 'system-spec-invalid';
it.each([
  ['declaration', changedDeclaration, 'system-spec-version-mismatch'],
  ['invalid content', {}, invalidSpec],
  ['invalid hash', catalogSpec, invalidSpec],
  ['empty Agent schedules', emptySchedules, invalidSpec],
  ['legacy Aggregate canonical selection', formerCanonical, invalidSpec],
] as const)(
  'rejects a retained SystemSpec with %s before SystemRepo writes storage',
  async (conflict, body, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const repo = exports.SystemRepo.getByName('system');
    const baseline =
      'systemName' in body
        ? { ...body, hash: hashSystemSpec(body) }
        : catalogSpec;
    const hash = conflict === 'invalid hash' ? 'a'.repeat(64) : baseline.hash;
    const raw =
      conflict === 'invalid content' ? '{}' : JSON.stringify(baseline);
    await repo.awaitStartup();
    await runInDurableObject(repo, (_, state) => {
      const { storage } = state;
      storage.sql.exec(
        'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
        hash,
        raw,
        '[]',
      );
      const before = readPreflightState(storage);
      expect(() => new SystemRepo(state, env)).toThrow(code);
      expect(readPreflightState(storage)).toEqual(before);
    });
    await evictDurableObject(repo);
    const api = new SystemApi(systemId);
    expect(
      (await api.acceptSystemSpec({ args: [], traceContext: null })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
  },
);

it('attests the serving runtime using the bound Instance catalog', async () => {
  const api = new SystemApi(systemId);
  const systemSpec = makeSystemSpec({ system });
  const repo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await repo.registerSystemSpec({ spec: systemSpec })).result._tag,
  ).toBe('Success');
  expect(
    (
      await api.preflightDeployment({
        args: [{ systemSpec }],
        traceContext: null,
      })
    ).result,
  ).toEqual({
    _tag: 'Success',
    success: {
      systemId,
      versionId: env.ZEROSPIN_VERSION_METADATA?.id ?? null,
      bootstrap: false,
      supportsAggregateBranchCheckpoints: true,
      supportsServiceBranchPaging: true,
      storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
      supportsUserBoundActorStorage: true,
      verifiedSubscriptionTimestamps: true,
      acceptedOwnerReleases: [],
      incumbentSystemSpec: systemSpec,
    },
  });
});

it('distinguishes an unavailable SystemRepo from a preflight denial', async () => {
  const api = new SystemApi(systemId);
  const systemSpec = catalogSpec;
  const quotaError =
    'Exceeded allowed volume of requests in Durable Objects free tier.';
  vi.spyOn(SystemRepo.prototype, 'preflightDeployment').mockRejectedValueOnce(
    new Error(quotaError),
  );
  const { result } = await api.preflightDeployment({
    args: [{ systemSpec }],
    traceContext: null,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: {
      code: 'zerospin-deployment-system-repo-unavailable',
      message: expect.stringContaining(quotaError),
    },
  });
});

it('rejects mutation when a deployment request reaches an unexpected Worker version', async () => {
  const api = new SystemApi(systemId);
  const request = {
    args: [{ expectedVersionId: 'different-version' }],
    traceContext: null,
  } satisfies Parameters<SystemApi['acceptSystemSpec']>[0];
  const mismatch = {
    _tag: 'Failure',
    failure: { code: 'zerospin-deployment-worker-version-mismatch' },
  };
  expect((await api.acceptSystemSpec(request)).result).toMatchObject(mismatch);
  expect((await api.initialize(request)).result).toMatchObject(mismatch);

  const repo = exports.SystemRepo.getByName('system');
  expect((await repo.initialize('different-version')).result).toMatchObject(
    mismatch,
  );
  expect((await repo.getAcceptedSystemSpec()).result).toEqual(unbound);
});

it.each([
  {
    name: 'mismatched SystemSpec hash',
    spec: { ...emptySpec, hash: hostedSpec.hash },
    reason: 'Submitted SystemSpec hash does not match the declaration.',
  },
  {
    name: 'missing release',
    spec: withoutAgent,
    reason:
      'Submitted Workers do not match the releases declared by the SystemSpec.',
  },
])(
  'rejects a hosted begin with a $name before cold startup',
  async ({ spec, reason }) => {
    const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
    const startup = vi.spyOn(SystemRepo.prototype, 'onRepoStartup');
    await runInDurableObject(
      exports.SystemRepo.getByName('system'),
      async (_, state) => {
        const { sql, kv } = state.storage;
        const schema = () =>
          sql.exec('SELECT sql FROM sqlite_schema ORDER BY name').toArray();
        const before = schema();
        const hosted = new SystemRepo(state, routing);
        await expect(
          withEnv(routing, () =>
            hosted.hostedDeployment(credential, {
              action: 'begin',
              spec,
              modules: [],
              ...newAttempt(1),
              expectedServingOrder: 0,
              expectedCatalogOrder: 0,
            }),
          ),
        ).rejects.toThrow(reason);
        expect(schema()).toEqual(before);
        expect(Array.from(kv.list())).toEqual([]);
        expect(startup).not.toHaveBeenCalled();
      },
    );
  },
);

/**
 * 1. Inspect empty storage and verify no catalog or ledger exists.
 * 2. Begin the deployment and verify provisioning has now occurred.
 */
it('inspects a cold hosted Instance without provisioning storage until begin', async () => {
  const credential = 'empty-hosted-instance';
  const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
  const spec = makeSystemSpec({
    system: makeSystem({ name: 'shopping', aggregates: {}, services: {} }),
  });
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (_, state) => {
      const { storage } = state;
      // 1. Cold inspection remains read-only.
      await storage.deleteAll();
      const hosted = new SystemRepo(state, routing);
      const execute = (command: unknown) =>
        withEnv(routing, () => hosted.hostedDeployment(credential, command));
      expect(await execute({ action: 'inspect', spec, modules: [] })).toEqual({
        status: 'inspected',
        snapshot: {
          servingOrder: 0,
          catalogOrder: 0,
          pins: [],
          retainedOwners: [],
        },
      });
      const tables = () =>
        storage.sql
          .exec(
            "SELECT name FROM sqlite_master WHERE name IN ('acceptedSystemSpecs', 'applied_migrations', 'repos')",
          )
          .toArray();
      expect(tables()).toEqual([]);
      expect(await storage.list()).toEqual(new Map());
      // 2. Begin can create the catalog and ledger.
      expect(
        await execute({
          action: 'begin',
          spec,
          modules: [],
          attemptId: crypto.randomUUID(),
          acceptanceOrder: 1,
          expectedServingOrder: 0,
          expectedCatalogOrder: 0,
        }),
      ).toEqual({ status: 'ready' });
      expect(tables()).toHaveLength(3);
    },
  );
});

it('inspects a fresh bootstrap without provisioning it before acceptance', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = catalogSpec;
  await runInDurableObject(repo, async (_incumbent, state) => {
    const { storage } = state;
    await storage.deleteAll();
    const bootstrap = new SystemRepo(state, {
      ...env,
      ZEROSPIN_DEPLOYMENT_BOOTSTRAP: true,
    });

    expect((await bootstrap.preflightDeployment(spec)).result._tag).toBe(
      'Success',
    );
    expect(
      storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE name IN ('acceptedSystemSpecs', 'applied_migrations', 'repos')",
        )
        .toArray(),
    ).toEqual([]);
    expect(await storage.list()).toEqual(new Map());

    expect((await bootstrap.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const catalog = storage.sql
      .exec('SELECT hash FROM acceptedSystemSpecs')
      .toArray();
    expect(catalog).toEqual([{ hash: spec.hash }]);
    expect((await bootstrap.preflightDeployment(spec)).result._tag).toBe(
      'Success',
    );
    expect(
      storage.sql.exec('SELECT hash FROM acceptedSystemSpecs').toArray(),
    ).toEqual(catalog);
  });
});

it('rejects a retained Team subscription without publisher opt-in before writing', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const candidate = makeSystemSpec({ system: chatroom });
  const retained = structuredClone(candidate);
  const publisher =
    retained.aggregates.team?.actorVersions.invitationPublisher?.[1];
  if (!publisher) throw new Error('Missing invitationPublisher@1');
  Reflect.deleteProperty(publisher, 'subscribable');
  const hash = hashSystemSpec(retained);

  await repo.awaitStartup();
  await runInDurableObject(repo, async (systemRepo, { storage }) => {
    expect((await systemRepo.preflightDeployment(candidate)).result._tag).toBe(
      'Success',
    );
    storage.sql.exec(
      'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
      hash,
      JSON.stringify({ ...retained, hash }),
      '[]',
    );
    const before = readPreflightState(storage);
    expect(
      (await systemRepo.preflightDeployment(candidate)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
    expect(readPreflightState(storage)).toEqual(before);
  });
});

it.each(['changed RAW selection', 'route-based Actor declaration'])(
  'rejects a retained %s during serving preflight without writes',
  async format => {
    const repo = exports.SystemRepo.getByName('system');
    const candidate = JSON.parse(JSON.stringify(makeSystemSpec({ system })));
    const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
    const definition = captureProjectionSource(
      db.findMany(reservationV1, {
        where: { RAW: row => sql`${row.id} IS NOT NULL` },
      }),
    ).definition;
    candidate.services.reservations.actorVersions.operator[1].selections.reservation.definition =
      definition;
    candidate.hash = hashSystemSpec(candidate);
    const retained = JSON.parse(JSON.stringify(candidate));
    const operator = retained.services.reservations.actorVersions.operator[1];
    if (format === 'route-based Actor declaration') {
      operator.identity = {
        pattern: '/:userId',
        claimsJsonSchema: operator.authentication.claimsJsonSchema,
        identityJsonSchema: Schema.toJsonSchemaDocument(
          Schema.Struct({ userId: Schema.String }),
        ),
      };
      operator.authentication = {
        credentialsJsonSchema: operator.authentication.credentialsJsonSchema,
      };
    } else {
      operator.selections.reservation.definition = JSON.parse(
        JSON.stringify(definition, (_key, part) => {
          if (!Array.isArray(part)) return part;
          if (part[0] === 'sql-selection-v2') return part[1];
          if (part[0] === 'scoped-column') return ['column', part[2], part[3]];
          if (part[0] === 'scoped-table') return ['table', part[2]];
          return part;
        }),
      );
    }
    retained.hash = hashSystemSpec(retained);
    expect(retained.hash).not.toBe(candidate.hash);

    await repo.awaitStartup();
    await runInDurableObject(repo, async (systemRepo, { storage }) => {
      storage.sql.exec(
        'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
        retained.hash,
        JSON.stringify(retained),
        '[]',
      );
      const before = readPreflightState(storage);
      expect(
        (await systemRepo.preflightDeployment(candidate)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: {
          code:
            format === 'route-based Actor declaration'
              ? 'system-spec-invalid'
              : 'system-spec-version-mismatch',
        },
      });
      expect(readPreflightState(storage)).toEqual(before);
    });
  },
);

async function openCatalog(spec = catalogSpec) {
  const repo = exports.SystemRepo.getByName('system');
  const { result } = await repo.registerSystemSpec({ spec });
  if (result._tag === 'Failure') throw result.failure;
  return repo;
}
const dispatcher = { serviceName: 'dispatcher', serviceVersion: 1 };
const build = {
  ...dispatcher,
  specHash: catalogSpec.hash,
  buildId: 'build-1',
  previousBuildId: null,
};
const unbound = { _tag: 'Success', success: null };

it('cannot publish or start execution before accepting the SystemSpec and build', async () => {
  const repo = exports.SystemRepo.getByName('system');
  expect((await repo.acceptServiceBuild(build)).result).toMatchObject(
    missingSpec,
  );
  expect((await repo.readAcceptedServiceBuild(dispatcher)).result).toEqual(
    unbound,
  );
  const position = { ...dispatcher, serviceIndex: 1 };
  expect((await repo.startServiceExecution(position)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-build-not-accepted' },
  });
  expect((await repo.getServiceExecutionBuild(position)).result).toEqual(
    unbound,
  );
});

it.each([
  [
    'unknown Service',
    { serviceName: 'unknown' },
    'service-build-release-not-accepted',
  ],
  [
    'unbound version',
    { serviceVersion: 2 },
    'service-build-release-not-accepted',
  ],
  [
    'external operations',
    { serviceName: 'reservations' },
    'service-build-external-operations-unsupported',
  ],
  ['unknown hash', { specHash: 'a'.repeat(64) }, 'system-spec-not-accepted'],
  ['malformed build', { buildId: '' }, 'service-build-input-invalid'],
] as const)(
  'does not publish a Service build with %s',
  async (_, change, code) => {
    const repo = await openCatalog();
    const candidate = { ...build, ...change };
    expect((await repo.acceptServiceBuild(candidate)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    const { serviceName, serviceVersion } = candidate;
    const read = await repo.readAcceptedServiceBuild({
      serviceName,
      serviceVersion,
    });
    expect(read.result).toEqual(unbound);
  },
);

it('keeps the original Service execution pinned across publication and eviction', async () => {
  const repo = await openCatalog();
  const first = { _tag: 'Success', success: 'build-1' };
  const second = { _tag: 'Success', success: 'build-2' };
  const next = { ...build, buildId: 'build-2', previousBuildId: 'build-1' };
  const alice = { ...dispatcher, serviceIndex: 1 };
  const bob = { ...dispatcher, serviceIndex: 2 };
  expect((await repo.acceptServiceBuild(build)).result).toEqual(first);
  expect((await repo.startServiceExecution(alice)).result).toEqual(first);
  expect((await repo.getServiceExecutionBuild(bob)).result).toEqual(unbound);
  expect((await repo.acceptServiceBuild(next)).result).toEqual(second);
  await evictDurableObject(repo);
  expect((await repo.acceptServiceBuild(next)).result).toEqual(second);
  const stale = await repo.acceptServiceBuild({ ...next, buildId: 'stale' });
  expect(stale.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-build-acceptance-conflict' },
  });
  expect((await repo.readAcceptedServiceBuild(dispatcher)).result).toEqual(
    second,
  );
  const other = { ...alice, serviceVersion: 2 };
  const mismatch = {
    _tag: 'Failure',
    failure: { code: 'service-execution-release-mismatch' },
  };
  expect((await repo.startServiceExecution(other)).result).toMatchObject(
    mismatch,
  );
  expect((await repo.getServiceExecutionBuild(other)).result).toMatchObject(
    mismatch,
  );
  expect((await repo.startServiceExecution(alice)).result).toEqual(first);
  expect((await repo.getServiceExecutionBuild(alice)).result).toEqual(first);
  expect((await repo.startServiceExecution(bob)).result).toEqual(second);
});

it('rejects unfinished Agent initialization without a matching catalog before writes', async () => {
  const spec = catalogSpec;
  const repo = await openCatalog();
  await runInDurableObject(repo, async (incumbent, state) => {
    const { kv } = state.storage;
    kv.put(PENDING_OWNER_INITIALIZATION, true);
    const before = Array.from(kv.list());
    expect((await incumbent.preflightDeployment(spec)).result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'system-spec-invalid',
        message: expect.stringContaining('Pending owner initialization'),
      },
    });
    expect(() => new SystemRepo(state, env)).toThrow(
      'Pending owner initialization',
    );
    expect(Array.from(kv.list())).toEqual(before);
    expect(await incumbent.hasAcceptedSystemSpec(spec.hash)).toBe(true);
  });
});

it('rejects a populated catalog without its current hash before provisioning storage', async () => {
  const spec = catalogSpec;
  const repo = await openCatalog();
  await runInDurableObject(repo, async (incumbent, state) => {
    state.storage.sql.exec('DROP TABLE currentSystemSpec');
    expect((await incumbent.preflightDeployment(spec)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
    expect(() => new SystemRepo(state, env)).toThrow('current SystemSpec hash');
    expect(
      state.storage.sql.exec('PRAGMA table_info(currentSystemSpec)').toArray(),
    ).toEqual([]);
    expect((await incumbent.getAcceptedSystemSpec(spec.hash)).result).toEqual({
      _tag: 'Success',
      success: spec,
    });
  });
});

const reservationsRelease = { serviceName: 'reservations', serviceVersion: 1 };
const workerPin = {
  release: reservationsRelease,
  specHash: catalogSpec.hash,
  versionId: 'accepted-worker-version',
};
const pinConflict = 'zerospin-owner-release-pin-conflict';
const invalidPins = 'zerospin-owner-release-pins-invalid';
it.each([
  ['foreign System', { systemId: 'sys_other' }, invalidPins],
  ['malformed version', { versionId: '' }, invalidPins],
  ['wrong hash', { specHash: 'a'.repeat(64) }, pinConflict],
  [
    'absent release',
    { release: { ...reservationsRelease, serviceVersion: 3 } },
    pinConflict,
  ],
] as const)(
  'rejects a Worker pin for %s before accepting the catalog',
  async (_, change, code) => {
    const repo = exports.SystemRepo.getByName('system');
    const pin = { systemId, ...workerPin, ...change };
    const reply = await repo.registerSystemSpec({
      spec: catalogSpec,
      ownerReleases: [pin],
    });
    expect(reply.result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await repo.hasAcceptedSystemSpec(catalogSpec.hash)).toBe(false);
  },
);

const acceptedPin = { ...workerPin, systemId };
it.each([
  ['foreign System', { ...acceptedPin, systemId: 'sys_other' }, invalidPins],
  ['wrong hash', { ...acceptedPin, specHash: 'a'.repeat(64) }, pinConflict],
] as const)(
  'refuses a %s pin before activating a deferred bootstrap',
  async (_fault, pin, code) => {
    const repo = exports.SystemRepo.getByName('system');
    await runInDurableObject(repo, async (_, state) => {
      const { storage } = state;
      await storage.deleteAll();
      const bootstrap = new SystemRepo(state, {
        ...env,
        ZEROSPIN_DEPLOYMENT_BOOTSTRAP: true,
      });
      const startup = vi.spyOn(bootstrap, 'onRepoStartup');
      const read = () => ({
        schema: storage.sql
          .exec('SELECT sql FROM sqlite_schema ORDER BY name')
          .toArray(),
        changes: storage.sql.exec('SELECT total_changes()').one(),
        markers: Array.from(storage.kv.list()),
      });
      const before = read();
      const reply = await bootstrap.registerSystemSpec({
        spec: catalogSpec,
        ownerReleases: [pin],
      });
      expect(reply.result).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
      expect(startup).not.toHaveBeenCalled();
      expect(read()).toEqual(before);
    });
  },
);

it.each([
  ['duplicate', [acceptedPin, acceptedPin]],
  ['replacement', [{ ...acceptedPin, versionId: 'other' }]],
  ['new release', [{ ...acceptedPin, release: dispatcher }]],
] as const)(
  'refuses a %s pin for a retained hash after eviction',
  async (_, ownerReleases) => {
    const repo = exports.SystemRepo.getByName('system');
    const spec = catalogSpec;
    const original = { spec, ownerReleases: [acceptedPin] };
    const accepted = {
      _tag: 'Success',
      success: {
        acceptedOwnerReleases: [acceptedPin],
        incumbentSystemSpec: spec,
        storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
        verifiedSubscriptionTimestamps: true,
      },
    };
    expect((await repo.registerSystemSpec(original)).result._tag).toBe(
      'Success',
    );
    await evictDurableObject(repo);
    expect((await repo.preflightDeployment(spec)).result).toEqual(accepted);
    const reply = await repo.registerSystemSpec({ spec, ownerReleases });
    expect(reply.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: pinConflict },
    });
    expect((await repo.preflightDeployment(spec)).result).toEqual(accepted);
  },
);

it('retains owner initialization and retries the current hash after eviction without rewriting it', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = catalogSpec;
  // Keep the native alarm pending during eviction and read-only inspection.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  clock.mockRestore();
  await evictDurableObject(systemRepo);
  await runInDurableObject(systemRepo, async (instance, { storage }) => {
    const { db, schema } = instance;
    const pending = storage.kv.get(PENDING_OWNER_INITIALIZATION);
    expect(pending).toEqual({
      hash: spec.hash,
      localAttemptId: expect.any(String),
    });
    expect(await storage.getAlarm()).not.toBeNull();
    const rows = db.select().from(schema.acceptedSystemSpecs).all();
    expect(rows).toHaveLength(1);
    expect(
      Effect.runSync(
        systemRepoDbConfig.tables.acceptedSystemSpecs.decodeRow(rows[0]),
      ),
    ).toEqual({ hash: spec.hash, spec, ownerReleases: [] });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    // Retrying re-arms the recovery alarm. Observe writes to snapshots
    // separately without installing triggers that change the checked schema.
    const queries = vi.spyOn(storage.sql, 'exec');
    expect((await instance.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect(
      queries.mock.calls.filter(([statement]) =>
        /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b.*acceptedSystemSpecs/is.test(
          statement,
        ),
      ),
    ).toEqual([]);
    queries.mockRestore();
    expect(storage.kv.get(PENDING_OWNER_INITIALIZATION)).toEqual(pending);
    expect(db.select().from(schema.acceptedSystemSpecs).all()).toEqual(rows);
  });
});

it('retains omitted releases but refuses to reselect the retired Agents', async () => {
  const systemRepo = await openCatalog();
  const spec = catalogSpec;
  const omitted = emptySpec;
  expect(
    (await systemRepo.registerSystemSpec({ spec: omitted })).result._tag,
  ).toBe('Success');
  const retired = {
    _tag: 'Failure',
    failure: { code: 'system-spec-version-mismatch' },
  };
  expect((await systemRepo.preflightDeployment(spec)).result).toMatchObject(
    retired,
  );
  expect((await systemRepo.registerSystemSpec({ spec })).result).toMatchObject(
    retired,
  );
  expect((await systemRepo.initialize()).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-not-accepted' },
  });
  expect((await systemRepo.getAcceptedSystemSpec()).result).toEqual({
    _tag: 'Success',
    success: omitted,
  });
  expect((await systemRepo.getAcceptedSystemSpec(spec.hash)).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
  expect(
    (
      await systemRepo.getAcceptedSystemSpec({
        serviceName: 'reservations',
        serviceVersion: 1,
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: spec });
  // A newer accepted snapshot does not revoke code using the earlier one.
  const chain = Effect.runSync(
    ServiceChain.getRepo({ key: { systemId, serviceName: 'dispatcher' } }),
  );
  expect((await chain.awaitStartup()).result._tag).toBe('Success');
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(
      db
        .select()
        .from(schema.acceptedSystemSpecs)
        .all()
        .map(row => row.hash)
        .toSorted(),
    ).toEqual([spec.hash, omitted.hash].toSorted());
  });
});

it('accepts and rereads normalized metadata whose repeated Actor bodies would exceed four MiB', async () => {
  const largeText = Schema.String.annotate({
    description: 'metadata'.repeat(16_384),
  });
  const note = makeModel({
    definition: defineModel({ name: 'largeNote', abbreviation: 'lnote' }),
    version: 1,
    attributes: { body: primitives.json({ schema: largeText }) },
    indexes: [],
  });
  const queries = makeQueryDbVersion({ models: { largeNote: note } });
  const viewer = makeActor({
    definition: defineServiceActor({ name: 'viewer' }),
    version: 1,
    db: queries,
    exposedModels: { largeNote: note },
    session: {},
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.Literal('viewer'),
      claimsSchema: Schema.Struct({ note: largeText }),
      authenticate: () =>
        Effect.succeed({
          identity: { userId: 'viewer' },
          claims: { note: 'large' },
        }),
    },
    selections: { largeNote: queries.findMany(note) },
  });
  const definition = { name: 'large-declarations' } as const;
  const models = { largeNote: note };
  const actors = { viewer };
  const first = makeService({ definition, version: 1, models, actors });
  const child = (version: number) =>
    upgradeService({
      version,
      models,
      actors,
      rebuildFrom: first,
    });
  const releases: Record<number, typeof first | ReturnType<typeof child>> = {
    1: first,
  };
  for (let version = 2; version <= 24; version++) {
    releases[version] = child(version);
  }
  const authored = makeSystem({
    name: system.name,
    aggregates: {},
    services: { 'large-declarations': { releases } },
  });
  const spec = makeSystemSpec({ system: authored });
  const owner = spec.services['large-declarations'];
  if (owner === undefined) throw new Error('Expected large owner metadata');
  const actor = owner.actorVersions.viewer?.[1];
  if (actor === undefined) {
    throw new Error('Expected normalized Actor metadata');
  }
  expect(
    new TextEncoder().encode(JSON.stringify(actor)).byteLength * 24,
  ).toBeGreaterThan(4 * 1024 * 1024);
  expect(
    new TextEncoder().encode(JSON.stringify(spec)).byteLength,
  ).toBeLessThan(1024 * 1024);
  expect(Object.keys(owner.modelVersions.largeNote ?? {})).toEqual(['1']);
  expect(Object.keys(owner.actorVersions.viewer ?? {})).toEqual(['1']);
  expect(owner.releases[24]?.models.largeNote).toBe(1);
  expect(owner.releases[24]?.actors.viewer).toBe(1);
  const systemRepo = exports.SystemRepo.getByName('system');
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  await evictDurableObject(systemRepo);
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    const row = db.select().from(schema.acceptedSystemSpecs).get();
    const accepted = Effect.runSync(
      systemRepoDbConfig.tables.acceptedSystemSpecs.decodeRow(row),
    );
    expect(accepted).toEqual({ hash: spec.hash, spec, ownerReleases: [] });
    expect(hashSystemSpec(accepted.spec)).toBe(spec.hash);
  });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
});

it('registers independent Agents and rejects an unavailable owner binding', () => {
  const owner = system.aggregates['agent-account'];
  expect(owner.agents['aggregate-expiry'].aggregateVersion).toBe(1);
  expect(owner.releases[1]).not.toHaveProperty('agents');
  expect(() =>
    Reflect.apply(makeSystem, null, [
      {
        ...system,
        aggregates: {
          account: { ...system.aggregates.account, agents: owner.agents },
        },
      },
    ]),
  ).toThrow('exact registered owner release');
});

it('locks Agent versions while allowing replacement independently of the owner', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = catalogSpec;
  const upgraded = makeSystemSpec({
    system: makeSystem({
      ...system,
      aggregates: {
        ...system.aggregates,
        'agent-account': {
          ...system.aggregates['agent-account'],
          agents: { 'aggregate-expiry': aggregateExpiryV2 },
        },
      },
    }),
  });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  await evictDurableObject(systemRepo);
  expect((await systemRepo.getAcceptedSystemSpec()).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
  expect(
    (await systemRepo.registerSystemSpec({ spec: upgraded })).result._tag,
  ).toBe('Success');
  expect((await systemRepo.registerSystemSpec({ spec })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-version-mismatch' },
  });
  expect((await systemRepo.getAcceptedSystemSpec()).result).toEqual({
    _tag: 'Success',
    success: upgraded,
  });
  const conflict = { ...structuredClone(upgraded) };
  const agent =
    conflict.aggregates['agent-account']?.agentVersions[
      'aggregate-expiry'
    ]?.[2];
  if (!agent) expect.fail('Missing replacement Agent');
  Reflect.set(agent.commandSchedules.expireScheduledReservation!, 'fields', [
    'expiresAt',
    'updatedAt',
  ]);
  conflict.hash = hashSystemSpec(conflict);
  expect(
    (await systemRepo.registerSystemSpec({ spec: conflict })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-version-mismatch' },
  });
  expect(
    (
      await systemRepo.registerSystemSpec({
        spec: {
          ...upgraded,
          aggregateAgents: {
            'agent-account': {
              'aggregate-expiry': { aggregateVersion: 99, agentVersion: 2 },
            },
          },
        },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-invalid' },
  });
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(db.select().from(schema.acceptedSystemSpecs).all()).toHaveLength(2);
  });
});

const reservations = catalogSpec.services.reservations!;
const releaseV1 = reservations.releases[1]!;

it.each([
  ['undeclared queries', { queries: {} }],
  ['model', { models: { ...releaseV1.models, reservation: 99 } }],
  ['Actor', { actors: { ...releaseV1.actors, operator: 99 } }],
  ['contract', { contracts: { ...releaseV1.contracts, missing: 1 } }],
  [
    'System grant',
    {
      trustedContracts: {
        ...releaseV1.trustedContracts,
        createReservation: 99,
      },
    },
  ],
  [
    'external',
    { external: { ...releaseV1.external, recordReservationWork: 99 } },
  ],
] as const)(
  'rejects invalid %s metadata even with a matching hash',
  async (_, change) => {
    const repo = exports.SystemRepo.getByName('system');
    const spec = structuredClone(catalogSpec);
    Object.assign(spec.services.reservations!.releases[1]!, change);
    const candidate = { ...spec, hash: hashSystemSpec(spec) };
    const { result } = await repo.registerSystemSpec({ spec: candidate });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
    expect(await repo.hasAcceptedSystemSpec(candidate.hash)).toBe(false);
    expect((await repo.getAcceptedSystemSpec()).result).toEqual({
      _tag: 'Success',
      success: null,
    });
  },
);

it('rejects a missing Aggregate contract during preflight even with a matching hash', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const body = structuredClone(catalogSpec);
  Object.assign(body.aggregates.account!.releases[1]!.contracts, {
    missing: 1,
  });
  const spec = { ...body, hash: hashSystemSpec(body) };
  expect((await repo.preflightDeployment(spec)).result).toMatchObject(
    malformed,
  );
  expect(await repo.hasAcceptedSystemSpec(spec.hash)).toBe(false);
});

it('rejects mismatching content without retaining a snapshot', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = { ...catalogSpec, systemName: 'changed' };
  expect((await repo.registerSystemSpec({ spec })).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-hash-mismatch' },
  });
  await runInDurableObject(repo, (_, { storage }) => {
    expect(
      storage.sql
        .exec("SELECT name FROM sqlite_master WHERE name='acceptedSystemSpecs'")
        .toArray(),
    ).toEqual([]);
  });
});

const history = makeSystemSpec({
  system: makeSystem({
    name: system.name,
    aggregates: {},
    services: { reservations: system.services.reservations },
  }),
});
const third = { ...releaseV1, version: 3 };
const operatorV1 = reservations.actorVersions.operator![1]!;
const reservation = reservations.modelVersions.reservation![1]!;
const create = reservations.contractVersions.createReservation![1]!;
it.each([
  [
    'contract',
    '"contract","createReservation","1"',
    {
      releases: { 3: third },
      contractVersions: {
        ...reservations.contractVersions,
        createReservation: {
          1: { ...create, resultJsonSchema: { type: 'string' } },
        },
      },
    },
  ],
  [
    'Actor claims',
    '"actor","operator","1"',
    {
      releases: { 3: third },
      actorVersions: {
        ...reservations.actorVersions,
        operator: {
          1: {
            ...operatorV1,
            authentication: {
              ...operatorV1.authentication!,
              claimsJsonSchema: { type: 'string' },
            },
          },
        },
      },
    },
  ],
  [
    'model index',
    '"model","reservation","1"',
    {
      releases: { 3: { ...third, actors: {} } },
      modelVersions: {
        reservation: {
          1: {
            ...reservation,
            indexes: [
              ...reservation.indexes,
              { name: 'changed_reservation_id', columns: ['id'] },
            ],
          },
        },
      },
    },
  ],
  [
    'Actor binding',
    '"release","1"',
    {
      releases: {
        1: { ...releaseV1, actors: { ...releaseV1.actors, operator: 2 } },
      },
    },
  ],
  [
    'System grant',
    '"release","1"',
    {
      releases: { 1: { ...releaseV1, trustedContracts: {} } },
    },
  ],
] as const)(
  'rejects a changed historical %s after omission without selecting or retaining it',
  async (_, fact, change) => {
    const repo = exports.SystemRepo.getByName('system');
    for (const spec of [history, emptySpec]) {
      expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
    }
    const body = {
      ...history,
      services: { reservations: { ...reservations, ...change } },
    };
    const spec = { ...body, hash: hashSystemSpec(body) };
    expect((await repo.registerSystemSpec({ spec })).result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'system-spec-version-mismatch',
        message: expect.stringContaining(
          `["service","reservations",${fact}] differ from accepted SystemSpec ${history.hash}`,
        ),
      },
    });
    expect(await repo.hasAcceptedSystemSpec(spec.hash)).toBe(false);
    expect((await repo.getAcceptedSystemSpec()).result).toEqual({
      _tag: 'Success',
      success: emptySpec,
    });
    expect((await repo.getAcceptedSystemSpec(history.hash)).result).toEqual({
      _tag: 'Success',
      success: history,
    });
  },
);

it('allows a new release to drop a System grant while retaining the Actor grants and contracts', async () => {
  const repo = exports.SystemRepo.getByName('system');
  for (const spec of [history, emptySpec]) {
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
  }
  const releases = { 3: { ...third, trustedContracts: {} } };
  const body = {
    ...history,
    services: { reservations: { ...reservations, releases } },
  };
  const spec = { ...body, hash: hashSystemSpec(body) };
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
  expect((await repo.getAcceptedSystemSpec()).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
});

it('gates physical registration by hash and records Aggregate membership during activation', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = catalogSpec;
  const registration: IRepoRegistration = {
    repoType: 'AggregateChain',
    repoName: `ac_${systemId}/acc_spec/account`,
    tableNames: ['commands'],
  };
  expect(
    (await systemRepo.registerRepo({ registration, systemSpecHash: spec.hash }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-not-accepted' },
  });
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(db.select().from(schema.acceptedSystemSpecs).all()).toEqual([]);
    expect(db.select().from(schema.repos).all()).toEqual([]);
    expect(db.select().from(schema.aggregates).all()).toEqual([]);
  });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect(
    (
      await systemRepo.registerRepo({
        registration,
        systemSpecHash: 'malformed',
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-invalid' },
  });
  await runInDurableObject(systemRepo, (_, { storage }) => {
    storage.sql
      .exec(`CREATE TRIGGER spec_no_insert BEFORE INSERT ON acceptedSystemSpecs BEGIN
      SELECT RAISE(ABORT, 'registration inserted a snapshot'); END`);
  });
  expect(
    (await systemRepo.registerRepo({ registration, systemSpecHash: spec.hash }))
      .result._tag,
  ).toBe('Success');
  const tableNames = ['commands', 'replaySubscribers'];
  expect(
    (
      await systemRepo.registerRepo({
        registration: { ...registration, tableNames },
        systemSpecHash: spec.hash,
      })
    ).result._tag,
  ).toBe('Success');
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(db.select().from(schema.acceptedSystemSpecs).all()).toHaveLength(1);
    expect(db.select().from(schema.aggregates).all()).toEqual([]);
    expect(
      db
        .select()
        .from(schema.repos)
        .all()
        .filter(row => row.repoType === registration.repoType),
    ).toEqual([
      {
        repoType: registration.repoType,
        repoName: registration.repoName,
        tableNames: JSON.stringify(tableNames),
      },
    ]);
  });
  expect(
    (
      await systemRepo.registerAggregate({
        aggregateName: 'account',
        // @ts-expect-error Membership rejects a non-string Aggregate ID at the RPC boundary.
        aggregateId: 42,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-registration-invalid' },
  });
  const aggregate = { aggregateName: 'account', aggregateId: 'acc_spec' };
  expect((await systemRepo.hasAggregate(aggregate)).result).toEqual({
    _tag: 'Success',
    success: false,
  });
  const aggregateChain = Effect.runSync(
    AggregateChain.getRepo({ key: { systemId, ...aggregate } }),
  );
  expect((await aggregateChain.awaitStartup()).result._tag).toBe('Success');
  expect((await systemRepo.hasAggregate(aggregate)).result).toEqual({
    _tag: 'Success',
    success: true,
  });
  expect((await systemRepo.registerAggregate(aggregate)).result._tag).toBe(
    'Success',
  );
  await runInDurableObject(systemRepo, ({ db, schema }, { storage }) => {
    storage.sql.exec('DROP TRIGGER spec_no_insert');
    expect(db.select().from(schema.acceptedSystemSpecs).all()).toHaveLength(1);
    expect(db.select().from(schema.aggregates).all()).toEqual([aggregate]);
  });
});

it('propagates Aggregate membership registration failure at startup', async () => {
  await openCatalog();
  const aggregateChain = Effect.runSync(
    AggregateChain.getRepo({
      key: { systemId, aggregateId: 'acc_spec', aggregateName: 'account' },
    }),
  );
  expect((await aggregateChain.awaitStartup()).result._tag).toBe('Success');
  const membershipFailure = await config.managedRuntime.runPromise(
    Effect.fail(makeZerospinError('drizzle-transaction-failed')).pipe(
      makeWorkerRpcEnvelope,
    ),
  );
  const registerAggregate = vi
    .spyOn(SystemRepo.prototype, 'registerAggregate')
    .mockResolvedValue(membershipFailure);
  await runInDurableObject(aggregateChain, async repo => {
    const result = await config.managedRuntime.runPromise(
      repo.onRepoStartup().pipe(Effect.exit),
    );
    expect(Exit.isFailure(result)).toBe(true);
    if (Exit.isFailure(result)) {
      expect(Cause.pretty(result.cause)).toContain(
        'drizzle-transaction-failed',
      );
    }
  });
  registerAggregate.mockRestore();
});

const ticketTable = systemRepoDbConfig.schema.sessionWebSocketTickets;
const readTickets = ({ db }: SystemRepo) =>
  db.select().from(ticketTable).orderBy(ticketTable.ticketHash).all();

it.each([
  ['aggregate', viewer],
  ['service', operator],
] as const)(
  'requires the serving SystemSpec before issuing a %s ticket',
  async (_, admission) => {
    const repo = exports.SystemRepo.getByName('system');
    const spec = makeSystemSpec({
      system: makeSystem({ name: 'other-candidate', aggregates: {} }),
    });
    expect((await repo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const random = vi.spyOn(crypto, 'getRandomValues');
    expect(
      (await repo.createSessionWebSocketTicket({ admission })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-not-accepted' },
    });
    expect(random.mock.calls.some(([bytes]) => bytes?.byteLength === 32)).toBe(
      false,
    );
    expect(await runInDurableObject(repo, readTickets)).toEqual([]);
  },
);

it('uses a unique ticket hash as the only lookup key', async () => {
  const repo = exports.SystemRepo.getByName('system');
  await repo.awaitStartup();
  await runInDurableObject(repo, (_, { storage: { sql } }) => {
    expect(
      sql
        .exec(
          `SELECT name, type, "notnull", pk FROM pragma_table_info('sessionWebSocketTickets')`,
        )
        .toArray(),
    ).toEqual([
      { name: 'ticketHash', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'sessionFamily', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'admission', type: 'TEXT', notnull: 1, pk: 0 },
      { name: 'expiresAt', type: 'INTEGER', notnull: 1, pk: 0 },
    ]);
    const index = sql
      .exec<{ name: string; unique: number }>(
        'PRAGMA index_list(sessionWebSocketTickets)',
      )
      .one();
    expect(index.unique).toBe(1);
    expect(
      sql.exec(`PRAGMA index_info('${index.name}')`).toArray(),
    ).toMatchObject([{ name: 'ticketHash' }]);
  });
});

it.each([
  ['aggregate', viewer],
  ['service', operator],
] as const)(
  'stores the %s admission and only a digest of its 30-second ticket',
  async (sessionFamily, admission) => {
    const repo = await openCatalog();
    const start = Date.now();
    const { result } = await repo.createSessionWebSocketTicket({ admission });
    const end = Date.now();
    if (result._tag !== 'Success') expect.fail('Expected a ticket');
    const ticket = result.success;
    expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(ticket),
    );
    const ticketHash = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    const rows = await runInDurableObject(repo, readTickets);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(ticket);
    const decoded = Effect.runSync(
      systemRepoDbConfig.tables.sessionWebSocketTickets.decodeRow(rows[0]),
    );
    expect(decoded).toStrictEqual({
      ticketHash,
      sessionFamily,
      admission,
      expiresAt: expect.any(Date),
    });
    expect(decoded.expiresAt.getTime()).toBeGreaterThanOrEqual(start + 30_000);
    expect(decoded.expiresAt.getTime()).toBeLessThanOrEqual(end + 30_000);
  },
);

const aggregateLock = viewer.aggregateSessionLock;
const serviceLock = operator.serviceSessionLock;
const viewerWithLock = (change: Partial<typeof aggregateLock>) => ({
  ...viewer,
  aggregateSessionLock: { ...aggregateLock, ...change },
});
const operatorWithLock = (change: Partial<typeof serviceLock>) => ({
  ...operator,
  serviceSessionLock: { ...serviceLock, ...change },
});
const { origin } = aggregateLock;
const aggregateUnsupported = 'aggregate-session-lock-unsupported';
const serviceUnsupported = 'service-session-lock-unsupported';
it.each([
  ['Aggregate name', { ...viewer, aggregateName: 'missing' }],
  ['Aggregate version', { ...viewer, aggregateVersion: 2 }],
  [
    'Aggregate projection includes a private field',
    { ...viewer, claims: { ...viewer.claims, projection: { userId: 'one' } } },
  ],
  [
    'Service projection includes a private field',
    { ...operator, projection: { userId: 'one' } },
  ],
  ['Aggregate ID mismatch', { ...viewer, aggregateId: 'acc_different' }],
  [
    'Aggregate claims',
    { ...viewer, claims: { ...viewer.claims, extra: true } },
  ],
  [
    'duplicate origin',
    { ...viewer, origin: { ...origin, claims: viewer.claims } },
  ],
  ['Aggregate session', viewerWithLock({ sessionName: '' })],
  [
    'Aggregate actor name',
    viewerWithLock({ origin: { ...origin, actorName: 'unknown' } }),
  ],
  [
    'Aggregate actor version',
    viewerWithLock({ origin: { ...origin, actorVersion: 2 } }),
  ],
  [
    'Aggregate contract',
    viewerWithLock({
      contracts: {
        receiveCommand: { commandName: 'receiveCommand', version: 2 },
      },
    }),
    aggregateUnsupported,
  ],
  ['Service name', { ...operator, serviceName: 'missing' }],
  ['Service version', { ...operator, serviceVersion: 2 }],
  [
    'missing department',
    { ...operator, claims: { ...operator.claims, claims: {} } },
  ],
  [
    'missing user',
    { ...operator, claims: { ...operator.claims, identity: {} } },
  ],
  ['duplicate actor', { ...operator, actorName: 'operator' }],
  ['Service session', operatorWithLock({ sessionName: '' })],
  ['Service actor name', operatorWithLock({ actorName: 'unknown' })],
  ['Service actor version', operatorWithLock({ actorVersion: 2 })],
  [
    'Service contract',
    operatorWithLock({
      contracts: {
        ...serviceLock.contracts,
        createReservation: { commandName: 'createReservation', version: 2 },
      },
    }),
    serviceUnsupported,
  ],
  [
    'Service operation without its model',
    { ...operator, serviceSessionLock: { ...serviceLock, models: {} } },
    serviceUnsupported,
  ],
  ['empty Node ID', { ...operator, nodeId: '' }],
] as const)(
  'refuses %s before generating a secret or cleaning up another ticket',
  async (_, admission, error?: string) => {
    const code = error ?? 'session-websocket-admission-invalid';
    const repo = await openCatalog();
    expect(
      (await repo.createSessionWebSocketTicket({ admission: viewer })).result
        ._tag,
    ).toBe('Success');
    const before = await runInDurableObject(repo, (instance, { storage }) => {
      storage.sql.exec('UPDATE sessionWebSocketTickets SET expiresAt = 0');
      return readTickets(instance);
    });
    const random = vi.spyOn(crypto, 'getRandomValues');
    const rejected = await Reflect.apply(
      repo.createSessionWebSocketTicket,
      repo,
      [{ admission }],
    );
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(random.mock.calls.some(([bytes]) => bytes?.byteLength === 32)).toBe(
      false,
    );
    expect(await runInDurableObject(repo, readTickets)).toEqual(before);
  },
);

it('rolls expiry cleanup back on insert failure and removes only expired tickets on retry', async () => {
  const repo = await openCatalog();
  const admission = operator;
  expect(
    (await repo.createSessionWebSocketTicket({ admission })).result._tag,
  ).toBe('Success');
  const [expired] = await runInDurableObject(repo, readTickets);
  expect(
    (await repo.createSessionWebSocketTicket({ admission })).result._tag,
  ).toBe('Success');
  await runInDurableObject(repo, async (instance, { storage: { sql } }) => {
    sql.exec(
      'UPDATE sessionWebSocketTickets SET expiresAt = ? WHERE ticketHash = ?',
      Date.now() - 1,
      expired!.ticketHash,
    );
    const before = readTickets(instance);
    sql.exec(`CREATE TRIGGER ticket_insert_failure BEFORE INSERT ON sessionWebSocketTickets BEGIN
      SELECT RAISE(ABORT, 'ticket insertion failed after expiry cleanup'); END`);
    await expect(
      instance.createSessionWebSocketTicket({ admission }),
    ).rejects.toThrow('Failed query: insert into "sessionWebSocketTickets"');
    expect(readTickets(instance)).toEqual(before);
    sql.exec('DROP TRIGGER ticket_insert_failure');
    expect(
      (await instance.createSessionWebSocketTicket({ admission })).result._tag,
    ).toBe('Success');
    const rows = readTickets(instance);
    expect(rows).toHaveLength(2);
    expect(rows).toContainEqual(
      before.find(row => row.ticketHash !== expired!.ticketHash),
    );
    expect(rows.some(row => row.ticketHash === expired!.ticketHash)).toBe(
      false,
    );
  });
});

const invalidServiceTicket = {
  _tag: 'Failure',
  failure: { code: 'service-session-websocket-ticket-invalid' },
};
it('spends a retained Service ticket exactly once across eviction and concurrent claims', async () => {
  const repo = await openCatalog();
  const admission = { ...operator, nodeId: 'node_ticket_actor' };
  const { result } = await repo.createSessionWebSocketTicket({ admission });
  if (result._tag !== 'Success') expect.fail('Expected a live Service ticket');
  const ticket = result.success;
  expect(
    (await repo.createSessionWebSocketTicket({ admission: viewer })).result
      ._tag,
  ).toBe('Success');
  const before = await runInDurableObject(repo, readTickets);
  await evictDurableObject(repo);
  await runInDurableObject(repo, async instance => {
    const { db } = instance;
    const wrong = consumeSessionWebSocketTicket({
      db,
      ticket,
      sessionFamily: 'aggregate',
    });
    expect(
      (
        await config.managedRuntime.runPromise(
          wrong.pipe(makeWorkerRpcEnvelope),
        )
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-session-websocket-ticket-invalid' },
    });
    expect(readTickets(instance)).toEqual(before);
    const replies = await Promise.all(
      [1, 2].map(() =>
        config.managedRuntime.runPromise(
          consumeSessionWebSocketTicket({
            db,
            ticket,
            sessionFamily: 'service',
          }).pipe(makeWorkerRpcEnvelope),
        ),
      ),
    );
    const results = replies.map(reply => reply.result);
    expect(results).toContainEqual({ _tag: 'Success', success: admission });
    expect(results).toContainEqual(
      expect.objectContaining({
        ...invalidServiceTicket,
        failure: expect.objectContaining(invalidServiceTicket.failure),
      }),
    );
    expect(readTickets(instance)).toEqual(
      before.filter(row => row.sessionFamily === 'aggregate'),
    );
  });
  await evictDurableObject(repo);
  await runInDurableObject(repo, async ({ db }) => {
    const retry = consumeSessionWebSocketTicket({
      db,
      ticket,
      sessionFamily: 'service',
    });
    expect(
      (
        await config.managedRuntime.runPromise(
          retry.pipe(makeWorkerRpcEnvelope),
        )
      ).result,
    ).toMatchObject(invalidServiceTicket);
  });
});

it.each([
  [
    'exact deadline',
    JSON.stringify(operator),
    0,
    'service-session-websocket-ticket-invalid',
  ],
  ['malformed JSON', '{', 1, 'session-websocket-ticket-row-invalid'],
  [
    'extra field',
    JSON.stringify({ ...operator, unrecognized: true }),
    1,
    'session-websocket-ticket-row-invalid',
  ],
  [
    'different family',
    JSON.stringify(viewer),
    1,
    'service-session-websocket-ticket-invalid',
  ],
] as const)(
  'burns a Service ticket on %s only when presented on the right route',
  async (_, admission, remaining, code) => {
    const repo = await openCatalog();
    const { result } = await repo.createSessionWebSocketTicket({
      admission: operator,
    });
    if (result._tag !== 'Success') expect.fail('Expected a Service ticket');
    const ticket = result.success;
    await runInDurableObject(repo, async (instance, { storage: { sql } }) => {
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now);
      sql.exec(
        'UPDATE sessionWebSocketTickets SET admission = ?, expiresAt = ?',
        admission,
        now + remaining,
      );
      const before = readTickets(instance);
      const { db } = instance;
      const wrong = consumeSessionWebSocketTicket({
        db,
        ticket,
        sessionFamily: 'aggregate',
      });
      expect(
        (
          await config.managedRuntime.runPromise(
            wrong.pipe(makeWorkerRpcEnvelope),
          )
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'aggregate-session-websocket-ticket-invalid' },
      });
      expect(readTickets(instance)).toEqual(before);
      const spend = consumeSessionWebSocketTicket({
        db,
        ticket,
        sessionFamily: 'service',
      }).pipe(makeWorkerRpcEnvelope);
      expect(
        (await config.managedRuntime.runPromise(spend)).result,
      ).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(readTickets(instance)).toEqual([]);
      expect(
        (await config.managedRuntime.runPromise(spend)).result,
      ).toMatchObject(invalidServiceTicket);
    });
  },
);
