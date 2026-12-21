import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import {
  captureProjectionSource,
  makeQueryDbVersion,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SYSTEM_WORKER_STORAGE_LAYOUT } from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { IRepoRegistration } from '@zerospin/core/system/types';
import { encodeError, makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { primitives } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { DurableObject, env, exports, withEnv } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import { afterEach, expect, vi } from 'vitest';

import type { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { makeMigratableDORepo } from '../../src/makeMigratableDORepo/makeMigratableDORepo.ts';
import {
  makeWorkerRpcEnvelope,
  runWorkerInvocation,
} from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceActorVersionChain } from '../../src/ServiceActorVersionChain/ServiceActorVersionChain.ts';
import { serviceActorVersionChainNameUtils } from '../../src/ServiceActorVersionChain/serviceActorVersionChainName.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { SystemApi } from '../../src/SystemApi/SystemApi.ts';
import { isAgentWakePaused } from '../../src/SystemRepo/hostedAgentWakeGate.ts';
import {
  commitHostedCatalog,
  prepareHostedCatalog,
} from '../../src/SystemRepo/hostedCatalog.ts';
import {
  decodeHostedDeployment,
  hostedDeployment,
  readHostedServing,
} from '../../src/SystemRepo/hostedDeployment/hostedDeployment.ts';
import { consumeSessionWebSocketTicket } from '../../src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts';
import {
  sessionAdmissionFamily,
  SessionAdmissionSchema,
  type ISessionAdmission,
} from '../../src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts';
import {
  AGGREGATE_BRANCH_STORAGE_KEY,
  ARCHIVE_BACKED_AGGREGATE_HISTORY_KEY,
  ORDINARY_CONTINUATION_STORAGE_KEY,
  SERVICE_BRANCH_STORAGE_KEY,
  SYSTEM_WORKER_STORAGE_LAYOUT_KEY,
  SystemRepo,
  USER_BOUND_ACTOR_STORAGE_KEY,
} from '../../src/SystemRepo/SystemRepo.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
} from '../../src/SystemRepo/systemRepoDbConfig.ts';
import { aggregateExpiryV2 } from '../agent-node-aggregate/aggregateExpiryV2.ts';
import { serviceExpiryV2 } from '../agent-node-service/serviceExpiryV2.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { agentReservationsV1 } from '../declarations/services/agentReservationsV1.ts';
import { testIn } from '../workerdProject.ts';

import './retireRelease.ts';
import config, { system } from './system.ts';

const it = testIn('repo-lifecycle');
const aggregateTest = testIn('repo-lifecycle-aggregate');
const serviceTest = testIn('repo-lifecycle-service');

it('admits the hosted release at its exact Repo address and fences a removed Agent', async () => {
  const serviceName = 'agent-reservations';
  const agentName = 'service-expiry';
  const owner = {
    release: { serviceName, serviceVersion: 1 },
    buildSha256: '1'.repeat(64),
    versionId: 'owner-v1',
    installationId: crypto.randomUUID(),
  };
  const agent = {
    release: { ...owner.release, agentName, agentVersion: 1 },
    buildSha256: '2'.repeat(64),
    versionId: 'agent-v1',
    installationId: crypto.randomUUID(),
  };
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      services: { [serviceName]: system.services[serviceName] },
      aggregates: {},
    }),
  });
  const systemId = getInstanceSystemId();
  const registration = {
    repoType: 'ServiceAgentNodeRepo' as const,
    repoName: `sanr_${systemId}/${serviceName}/${agentName}`,
    tableNames: ['wakes'],
  };
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async ({ db }, state) => {
      const { storage } = state;
      const credential = 'hosted-test-issuer';
      const hostedRepo = new SystemRepo(state, {
        ...env,
        ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential,
      });
      const prepare = (
        candidate: typeof spec,
        pins: (typeof owner | typeof agent)[],
      ) =>
        config.managedRuntime.runPromise(
          prepareHostedCatalog(db, storage.kv, systemId, candidate, pins),
        );
      const active = await prepare(spec, [owner, agent]);
      db.transaction(tx =>
        commitHostedCatalog(tx, storage.kv, active, {
          attemptId: crypto.randomUUID(),
          acceptanceOrder: 1,
        }),
      );
      const { versionId, ...ownerScope } = owner;
      const hosted = { credential, versionId, scope: ownerScope };
      const read = {
        repoType: 'ServiceVersionRepo' as const,
        repoName: `svr_${systemId}/${serviceName}/1`,
        release: owner.release,
        durableObjectId: 'owner-repo-id',
        registrationId: crypto.randomUUID(),
      };
      expect(
        (
          await hostedRepo.registerReleaseUse(read, {
            ...hosted,
            versionId: 'other-installation',
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'release-use-registration-invalid' },
      });
      expect(
        (await hostedRepo.registerReleaseUse(read, hosted)).result._tag,
      ).toBe('Success');
      expect(
        (await hostedRepo.releaseReleaseUse(read, hosted)).result._tag,
      ).toBe('Success');
      const scope = {
        release: agent.release,
        buildSha256: agent.buildSha256,
        installationId: agent.installationId,
      };
      expect(
        (
          await hostedRepo.getHostedSystemSpec(
            credential,
            scope,
            agent.versionId,
          )
        ).result,
      ).toEqual({
        _tag: 'Success',
        success: spec,
      });
      expect(
        (
          await hostedRepo.getHostedSystemSpec(
            credential,
            scope,
            'unknown-version',
          )
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'system-spec-not-accepted' },
      });
      const admit = (
        name: string,
        versionId: string,
        installationId = agent.installationId,
      ) =>
        hostedRepo
          .registerHostedRepo(
            credential,
            { ...scope, installationId },
            { ...registration, repoName: name },
            versionId,
          )
          .then(envelope => envelope.result);
      expect(await admit(registration.repoName, 'agent-v1')).toMatchObject({
        _tag: 'Success',
      });
      expect(
        await admit(registration.repoName, 'agent-v1', crypto.randomUUID()),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'agent-node-deployment-pending' },
      });
      expect(
        await admit(registration.repoName, 'unknown-version'),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'agent-node-deployment-pending' },
      });
      expect(
        await admit(registration.repoName + '-other', 'agent-v1'),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'system-spec-not-accepted' },
      });
      const empty = makeSystemSpec({
        system: makeSystem({ name: 'shopping', aggregates: {}, services: {} }),
      });
      const removed = makeSystemSpec({
        system: makeSystem({
          name: 'shopping',
          aggregates: {},
          services: { [serviceName]: { releases: { 1: agentReservationsV1 } } },
        }),
      });
      const next = await prepare(removed, [owner]);
      db.transaction(tx =>
        commitHostedCatalog(tx, storage.kv, next, {
          attemptId: crypto.randomUUID(),
          acceptanceOrder: 2,
        }),
      );
      expect(await admit(registration.repoName, 'agent-v1')).toMatchObject({
        _tag: 'Success',
        success: 1,
      });
      expect(
        await admit(registration.repoName, 'unknown-version'),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'agent-node-deployment-pending' },
      });
      const noOwners = await prepare(empty, []);
      db.transaction(tx =>
        commitHostedCatalog(tx, storage.kv, noOwners, {
          attemptId: crypto.randomUUID(),
          acceptanceOrder: 3,
        }),
      );
      expect(
        (
          await hostedRepo.getHostedSystemSpec(
            credential,
            ownerScope,
            versionId,
          )
        ).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { hash: removed.hash },
      });
      expect(
        (
          await hostedRepo.registerHostedRepo(
            credential,
            ownerScope,
            {
              repoType: read.repoType,
              repoName: read.repoName,
              tableNames: [],
            },
            versionId,
          )
        ).result._tag,
      ).toBe('Success');
      const changed = await hostedRepo.hostedDeployment(credential, {
        action: 'inspect',
        attemptId: crypto.randomUUID(),
        acceptanceOrder: 1,
        spec: removed,
        modules: [{ release: owner.release, buildSha256: 'f'.repeat(64) }],
      });
      expect(changed).toMatchObject({
        outcome: 'failed',
        reason: 'Cannot change the executable of an accepted owner release.',
      });
    },
  );
});

it('returns typed RPC failures for malformed hosted registrations and SystemSpec requests', async () => {
  const credential = 'hosted-test-issuer';
  const scope = {
    release: { serviceName: 'reservations', serviceVersion: 1 },
    buildSha256: 'a'.repeat(64),
    installationId: crypto.randomUUID(),
  };
  const registration = {
    repoType: 'ServiceVersionRepo',
    repoName: 'service',
    tableNames: [],
  };
  const failure = {
    result: { _tag: 'Failure', failure: { code: 'system-spec-invalid' } },
  };
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (_, state) => {
      const repo = new SystemRepo(state, {
        ...env,
        ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential,
      });
      for (const [inputScope, versionId] of [
        [null, 'version'],
        [{ ...scope, installationId: 'invalid' }, 'version'],
        [scope, ''],
        [scope, 1],
      ]) {
        expect(
          await repo.registerHostedRepo(
            credential,
            inputScope,
            registration,
            versionId,
          ),
        ).toMatchObject(failure);
        expect(
          await repo.getHostedSystemSpec(credential, inputScope, versionId),
        ).toMatchObject(failure);
      }
      expect(
        await repo.registerHostedRepo(credential, scope, null, 'version'),
      ).toMatchObject(failure);
      expect(
        await repo.registerHostedRepo(
          credential,
          scope,
          { ...registration, tableNames: [1] },
          'version',
        ),
      ).toMatchObject(failure);
    },
  );
});

it('waits for every overlapping provider write to settle before reopening a rejected cutover', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      aggregates: {},
      services: {
        'agent-reservations': { releases: { 1: agentReservationsV1 } },
      },
    }),
  });
  const release = { serviceName: 'agent-reservations', serviceVersion: 1 };
  const modules = [{ release, buildSha256: 'a'.repeat(64) }];
  const rejected = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const corrected = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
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
    await call({ action: 'begin', ...rejected, spec, modules });
    const first = crypto.randomUUID(),
      second = crypto.randomUUID();
    const claim = (writeId: string) =>
      call({
        action: 'claimWrite',
        ...rejected,
        writeId,
        release,
        revision: null,
      });
    await claim(first);
    await claim(second);
    await call({ action: 'rejectWrite', ...rejected, writeId: first });
    expect(await claim(crypto.randomUUID())).toEqual({ status: 'rejected' });
    await expect(
      call({ action: 'abort', ...rejected, pins: [] }),
    ).rejects.toThrow('hosted-deployment-busy');
    await expect(
      call({ action: 'begin', ...corrected, spec, modules }),
    ).rejects.toThrow('hosted-deployment-busy');
    // The outstanding request was a conditional create at an address that still does not exist.
    await call({
      action: 'settleWrites',
      ...rejected,
      release,
      revision: null,
    });
    expect(
      await call({ action: 'abort', ...rejected, pins: [] }),
    ).toMatchObject({ outcome: 'failed' });
    expect(
      await call({ action: 'begin', ...corrected, spec, modules }),
    ).toEqual({ status: 'ready' });
    expect(await claim(crypto.randomUUID())).toMatchObject({
      status: 'complete',
      outcome: 'failed',
    });
  });
});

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
  const attempt = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
  await runInDurableObject(
    exports.SystemRepo.getByName('system'),
    async (_, state) => {
      const credential = 'hosted-readiness';
      const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
      const repo = new SystemRepo(state, routing);
      const execute = (command: unknown) =>
        withEnv(routing, () => repo.hostedDeployment(credential, command));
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
        spec: initial,
        modules: modules.slice(1),
      });
      const serving = await execute({
        action: 'commit',
        ...first,
        pins: pins.slice(1),
      });
      expect(serving).toMatchObject({ outcome: 'activated', servingOrder: 1 });
      const { servingDeploymentId } = readHostedServing(state.storage.kv);
      expect(servingDeploymentId).toBeTruthy();
      await repo.registerAggregate({
        aggregateName: 'account',
        aggregateId: 'acc_warm',
      });
      const entered = Promise.withResolvers<void>();
      const materialized = Promise.withResolvers<void>();
      const done = {
        result: { _tag: 'Success', success: undefined },
        telemetry: emptyTelemetryBatch(),
      };
      const enrollment = Promise.withResolvers<void>();
      const enrolled = Promise.withResolvers<void>();
      const enroll = vi
        .fn(async () => ({
          result: { _tag: 'Success', success: attempt },
          telemetry: emptyTelemetryBatch(),
        }))
        .mockImplementationOnce(async () => {
          enrollment.resolve();
          await enrolled.promise;
          throw new Error('lost enrollment reply');
        });
      Reflect.set(routing, 'SERVICE_CHAIN', {
        getByName: () => ({ enrollServiceReleases: enroll }),
      });
      const startup = Promise.withResolvers<void>();
      const started = Promise.withResolvers<void>();
      const startService = vi
        .fn(async () => {
          startup.resolve();
          await started.promise;
          return done;
        })
        .mockRejectedValueOnce(new Error('interrupted owner startup'));
      Reflect.set(routing, 'SERVICE_VERSION_REPO', {
        getByName: () => ({ awaitStartup: startService }),
      });
      const enrollAggregate = vi.fn(async () => done);
      Reflect.set(routing, 'AGGREGATE_CHAIN', {
        getByName: () => ({ enrollAggregateReleases: enrollAggregate }),
      });
      Reflect.set(routing, 'AGGREGATE_VERSION_REPO', {
        getByName: () => ({
          awaitStartup: async () => {
            entered.resolve();
            await materialized.promise;
            return done;
          },
        }),
      });
      await execute({ action: 'begin', ...attempt, spec, modules });
      const firstCommit = execute({ action: 'commit', ...attempt, pins });
      await enrollment.promise;
      expect(startService).not.toHaveBeenCalled();
      expect(await execute({ action: 'read' })).toMatchObject({
        servingOrder: 1,
        servingDeploymentId,
        pendingAttemptId: attempt.attemptId,
      });
      enrolled.resolve();
      await expect(firstCommit).rejects.toThrow('lost enrollment reply');
      await expect(
        execute({ action: 'commit', ...attempt, pins }),
      ).rejects.toThrow('interrupted owner startup');
      expect(state.storage.kv.get(PENDING_OWNER_INITIALIZATION)).toEqual({
        hash: spec.hash,
        hosted: {
          ...attempt,
          services: [
            { serviceName: release.serviceName, startupVersions: [1] },
          ],
        },
      });
      const commit = execute({ action: 'commit', ...attempt, pins });
      try {
        expect(await Promise.race([startup.promise, commit])).toBeUndefined();
        expect(enroll).toHaveBeenCalledWith({
          ...attempt,
          releases: [{ version: 1 }],
        });
        expect(enrollAggregate).not.toHaveBeenCalled();
        expect(await execute({ action: 'resume', ...attempt })).toMatchObject({
          status: 'pending',
        });
        expect(await execute({ action: 'read' })).toMatchObject({
          servingOrder: 1,
          servingDeploymentId,
          servingAttemptId: first.attemptId,
        });
        started.resolve();
        expect(await Promise.race([entered.promise, commit])).toBeUndefined();
        expect(enrollAggregate).toHaveBeenCalled();
        expect(startService).toHaveBeenCalledTimes(2);
        await expect(
          execute({ action: 'receipt', ...attempt }),
        ).rejects.toThrow('hosted-deployment-incomplete');
        expect(await execute({ action: 'read' })).toMatchObject({
          servingOrder: 1,
          servingDeploymentId,
          servingAttemptId: first.attemptId,
        });
        const { namespaceIds: _namespaceIds, versionId, ...scope } = pins[1]!;
        expect(
          (await repo.getHostedSystemSpec(credential, scope, versionId)).result
            ._tag,
        ).toBe('Success');
      } finally {
        started.resolve();
        materialized.resolve();
      }
      expect(await commit).toMatchObject({
        outcome: 'activated',
        servingOrder: 2,
      });
      expect(
        state.storage.kv.get(PENDING_OWNER_INITIALIZATION),
      ).toBeUndefined();

      // The next catalog still omits the same Service. Its own empty inventory
      // must arrive even though the preceding omission already changed the hash.
      const old = { attemptId: crypto.randomUUID(), acceptanceOrder: 3 };
      const next = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
      const empty = { spec: initial, modules: modules.slice(1) };
      const firstOmission = Promise.withResolvers<void>();
      const secondOmission = Promise.withResolvers<void>();
      const lateReply = Promise.withResolvers<void>();
      const finalReply = Promise.withResolvers<void>();
      enroll
        .mockImplementationOnce(async () => {
          firstOmission.resolve();
          await lateReply.promise;
          return { ...done, result: { _tag: 'Success', success: old } };
        })
        .mockImplementationOnce(async () => {
          secondOmission.resolve();
          await finalReply.promise;
          return { ...done, result: { _tag: 'Success', success: next } };
        });
      await execute({ action: 'begin', ...old, ...empty });
      const interrupted = execute({
        action: 'commit',
        ...old,
        pins: pins.slice(1),
      });
      await firstOmission.promise;
      await execute({ action: 'begin', ...next, ...empty });
      const superseding = execute({
        action: 'commit',
        ...next,
        pins: pins.slice(1),
      });
      expect(
        await Promise.race([secondOmission.promise, superseding]),
      ).toBeUndefined();
      expect(enroll).toHaveBeenLastCalledWith({ ...next, releases: [] });
      lateReply.resolve();
      await expect(interrupted).rejects.toThrow('system-spec-not-accepted');
      expect(state.storage.kv.get(PENDING_OWNER_INITIALIZATION)).toMatchObject({
        hosted: next,
      });
      finalReply.resolve();
      expect(await superseding).toMatchObject({
        outcome: 'activated',
        servingOrder: 4,
      });
    },
  );
});

it('keeps the successful reuse order and resumes a cutover interrupted after catalog persistence', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'shopping',
      aggregates: {},
      services: { 'agent-reservations': system.services['agent-reservations'] },
    }),
  });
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
    const credential = 'hosted-history-test';
    const routing = { ...env, ZEROSPIN_HOSTED_DEPLOYMENT_KEY: credential };
    const hosted = new SystemRepo(state, routing);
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
        enrollServiceReleases: async (request: typeof first) => ({
          result: { _tag: 'Success', success: request },
          telemetry: emptyTelemetryBatch(),
        }),
      }),
    };
    Reflect.set(routing, 'SERVICE_CHAIN', ownerNamespace);
    Reflect.set(routing, 'SERVICE_VERSION_REPO', ownerNamespace);
    const openHostedAgentRepo = vi.fn(async () => ({ initialize }));
    const recoverHostedDeployment = vi.fn(async () => {
      expect(await execute({ action: 'resume', ...first })).toMatchObject({
        status: 'pending',
      });
      await execute({ action: 'commit', ...first, pins });
    });
    Reflect.set(routing, 'ZEROSPIN_HOSTED_INSTANCE_ROUTING', {
      recoverHostedDeployment,
      openAgent: async () => ({
        openHostedAgentRepo,
        [Symbol.dispose]: vi.fn(),
      }),
    });
    const execute = (command: unknown) =>
      withEnv(routing, () => hosted.hostedDeployment(credential, command));
    await execute({ action: 'saveProgram', buildSha256, javascript: 'abc' });
    expect(
      await execute({
        action: 'begin',
        ...first,
        spec,
        modules,
        recover: true,
      }),
    ).toEqual({ status: 'ready' });
    expect(isAgentWakePaused(state.storage.kv, agent)).toBe(true);
    await expect(execute({ action: 'commit', ...first, pins })).rejects.toThrow(
      'lost activation reply',
    );
    expect(openHostedAgentRepo).toHaveBeenCalledWith(
      'SERVICE_AGENT_NODE_REPO',
      `sanr_${getInstanceSystemId()}/agent-reservations/service-expiry`,
    );
    expect(initialize).toHaveBeenCalledWith(true, {
      serviceVersion: 1,
      agentVersion: 1,
    });
    // The replacement can register and install its snapshot before the deployment result is visible.
    expect(await instance.hasAcceptedSystemSpec(spec.hash)).toBe(true);
    expect(isAgentWakePaused(state.storage.kv, agent)).toBe(false);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    const retry = withEnv(routing, () => hosted.alarm());
    await installing.promise;
    expect(initialize).toHaveBeenLastCalledWith(false, {
      serviceVersion: 1,
      agentVersion: 1,
    });
    await expect(execute({ action: 'receipt', ...first })).rejects.toThrow(
      'hosted-deployment-incomplete',
    );
    expect(await execute({ action: 'read' })).toMatchObject({
      servingOrder: 0,
      pendingAttemptId: first.attemptId,
    });
    snapshot.resolve();
    await retry;
    await recoverHostedDeployment.mock.results[0]?.value;
    clock.mockRestore();
    expect(recoverHostedDeployment).toHaveBeenCalledWith(
      expect.objectContaining(first),
    );
    expect(await execute({ action: 'receipt', ...first })).toMatchObject({
      outcome: 'activated',
      servingOrder: 1,
    });
    expect(isAgentWakePaused(state.storage.kv, agent)).toBe(false);
    const beginLater = { action: 'begin', ...later, spec, modules };
    expect(await execute({ ...beginLater, expectedServingOrder: 0 })).toEqual({
      status: 'retryPreparation',
    });
    expect(await execute({ action: 'read' })).toMatchObject({
      pendingAttemptId: '',
    });
    await execute({ ...beginLater, expectedServingOrder: 1 });
    const reuse = await execute({ action: 'commit', ...later, pins });
    expect(reuse).toMatchObject({
      outcome: 'reused',
      servingAttemptId: first.attemptId,
      servingOrder: 3,
    });
    const stale = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    const superseded = await execute({
      action: 'inspect',
      ...stale,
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

    const historyName = `sagc_${getInstanceSystemId()}/agent-reservations/1/service-expiry/1`;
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
          {
            repoType: 'ServiceAgentVersionChain',
            repoName: historyName,
            tableNames: ['initialCheckpoint'],
          },
          firstAgent.versionId,
        )
      ).result._tag,
    ).toBe('Success');

    const replacement = makeSystemSpec({
      system: makeSystem({
        name: 'shopping',
        aggregates: {},
        services: {
          'agent-reservations': {
            releases: { 1: agentReservationsV1 },
            agents: { 'service-expiry': serviceExpiryV2 },
          },
        },
      }),
    });
    const failed = { attemptId: crypto.randomUUID(), acceptanceOrder: 4 };
    const release = { ...agent, agentVersion: 2 };
    const claim = { writeId: crypto.randomUUID(), revision: 'v1' };
    await execute({
      action: 'begin',
      ...failed,
      spec: replacement,
      modules: [modules[0], { release, buildSha256: 'b'.repeat(64) }],
    });
    const interruptedReuse = {
      attemptId: crypto.randomUUID(),
      acceptanceOrder: 5,
    };
    await execute({ action: 'begin', ...interruptedReuse, spec, modules });
    const writeId = crypto.randomUUID();
    await execute({
      action: 'claimWrite',
      ...interruptedReuse,
      writeId,
      release: agent,
      revision: 'v1',
    });
    await execute({ action: 'rejectWrite', ...interruptedReuse, writeId });
    await execute({ action: 'abort', ...interruptedReuse, pins });
    expect(await execute({ action: 'resume', ...failed })).toMatchObject({
      status: 'pending',
      intent: { attemptId: failed.attemptId, spec: { hash: replacement.hash } },
    });
    await execute({ action: 'claimWrite', ...failed, release, ...claim });
    const scope = {
      release,
      buildSha256: 'b'.repeat(64),
      installationId: claim.writeId,
    };
    const alarm = (
      repoName = historyName,
      installationId = scope.installationId,
    ) =>
      hosted.checkServiceAgentHistoryAlarm(credential, {
        repoName,
        scope: { ...scope, installationId },
        versionId: 'v2',
      });
    await expect(alarm()).resolves.toBe('pending');
    await expect(alarm(historyName, crypto.randomUUID())).rejects.toThrow();
    await expect(
      alarm(historyName.replace('reservations/1/', 'reservations/2/')),
    ).rejects.toThrow();

    await execute({
      action: 'rejectLive',
      ...failed,
      writeId: claim.writeId,
      revision: 'v2',
    });
    await expect(alarm()).resolves.toBe('pending');
    const restored = {
      ...pins[1],
      installationId: crypto.randomUUID(),
      versionId: 'restored',
    };
    await expect(
      execute({
        action: 'abort',
        ...failed,
        pins: [pins[0], { ...restored, namespaceIds: { Repo: 'wrong' } }],
      }),
    ).rejects.toThrow('hosted-deployment-conflict');
    expect(isAgentWakePaused(state.storage.kv, agent)).toBe(true);
    await execute({ action: 'abort', ...failed, pins: [pins[0], restored] });
    await expect(alarm()).rejects.toThrow();
    expect(isAgentWakePaused(state.storage.kv, agent)).toBe(false);
    expect(await execute({ action: 'receipt', ...failed })).toMatchObject({
      outcome: 'failed',
      servingAttemptId: first.attemptId,
      servingOrder: 3,
    });

    const change = { attemptId: crypto.randomUUID(), acceptanceOrder: 6 };
    const replacementModules = [
      modules[0],
      { release, buildSha256: scope.buildSha256 },
    ];
    const replacementPins = [
      pins[0],
      { ...scope, versionId: 'v2', namespaceIds: pins[1]!.namespaceIds },
    ];
    initialize.mockResolvedValueOnce(reply('invalid wake deadline'));
    await execute({
      action: 'begin',
      ...change,
      spec: replacement,
      modules: replacementModules,
    });
    const failure = await execute({
      action: 'commit',
      ...change,
      pins: replacementPins,
    });
    expect(failure).toMatchObject({
      outcome: 'failed',
      reason: expect.stringMatching(/service-expiry.*invalid wake deadline/),
      servingOrder: 3,
    });
    expect(await execute({ action: 'receipt', ...change })).toEqual(failure);
    expect(
      await execute({ action: 'commit', ...change, pins: replacementPins }),
    ).toEqual(failure);
    const interrupted = { attemptId: crypto.randomUUID(), acceptanceOrder: 7 };
    await execute({
      action: 'begin',
      ...interrupted,
      spec: replacement,
      modules: replacementModules,
    });
    initialize.mockRejectedValueOnce(new Error('snapshot interrupted'));
    await expect(
      execute({ action: 'commit', ...interrupted, pins: replacementPins }),
    ).rejects.toThrow('snapshot interrupted');
    const next = { attemptId: crypto.randomUUID(), acceptanceOrder: 8 };
    await execute({
      action: 'begin',
      ...next,
      spec: replacement,
      modules: replacementModules,
    });
    expect(
      await execute({ action: 'commit', ...next, pins: replacementPins }),
    ).toMatchObject({
      outcome: 'activated',
      servingOrder: 8,
      servingAttemptId: next.attemptId,
    });
    expect(await execute({ action: 'receipt', ...interrupted })).toMatchObject({
      outcome: 'failed',
      servingOrder: 8,
    });
    expect(initialize).toHaveBeenLastCalledWith(true, {
      serviceVersion: 1,
      agentVersion: 2,
    });
  });
});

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
    const systemId = getInstanceSystemId();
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
      ).toContain(getInstanceSystemId());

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
    let startup: Promise<unknown> | undefined;
    vi.spyOn(state, 'blockConcurrencyWhile').mockImplementation(callback => {
      const pending = callback();
      void pending.catch(() => {});
      startup = pending;
      return pending;
    });
    vi.spyOn(SystemRepo.prototype, 'onRepoStartup').mockReturnValue(
      Effect.fail(failure),
    );
    new SystemRepo(state, env);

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

const aggregateViewer = system.aggregates.account.releases[1].actors.viewer;
const serviceOperator =
  system.services.reservations.releases[1].actors.operator;
const aggregateActorAdmission: Extract<
  ISessionAdmission,
  { kind: 'aggregateActor' }
> = {
  kind: 'aggregateActor',
  aggregateId: 'acc_ticket',
  aggregateName: 'account',
  aggregateVersion: 1,
  nodeId: null,
  claims: { aggregateId: 'acc_ticket', userId: 'one' },
  aggregateSessionLock: Schema.decodeUnknownSync(
    SessionAdmissionSchema.members[0].fields.aggregateSessionLock,
  )(
    makeAggregateSessionLock({
      aggregateName: 'account',
      aggregateVersion: 1,
      actorName: 'viewer',
      actorVersion: 1,
      sessionName: 'viewer',
      claimsSchema: aggregateViewer.claimsSchema,
      models: aggregateViewer.exposedModels,
      modelNames: Object.keys(aggregateViewer.exposedModels),
      contracts: aggregateViewer.contracts,
    }),
  ),
};
const serviceActorAdmission: Extract<
  ISessionAdmission,
  { kind: 'serviceActor' }
> = {
  kind: 'serviceActor',
  serviceName: 'reservations',
  serviceVersion: 1,
  nodeId: null,
  claims: { userId: 'one', department: 'tickets' },
  serviceSessionLock: makeServiceSessionLock({
    kind: 'service',
    serviceName: 'reservations',
    serviceVersion: 1,
    actorName: 'operator',
    actorVersion: 1,
    sessionName: 'operator',
    claimsSchema: serviceOperator.claimsSchema,
    contracts: serviceOperator.contracts,
    models: serviceOperator.exposedModels,
    modelNames: Object.keys(serviceOperator.exposedModels),
  }),
};
afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('dispatches the native ServiceChain alarm once after schema and activation', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );

  const nativeEvents: string[] = [];
  const registerRepoMethod = SystemRepo.prototype.registerRepo;
  vi.spyOn(SystemRepo.prototype, 'registerRepo').mockImplementation(
    function (this: SystemRepo, props) {
      const { registration, systemSpecHash } = props;
      if (registration.repoName === `sc_${getInstanceSystemId()}/dispatcher`) {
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
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/dispatcher`,
  );
  await runInDurableObject(source, (_, { storage }) =>
    storage.setAlarm(Date.now() + 60_000),
  );
  expect(nativeEvents).toEqual(['activation']);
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
        repoName: `sc_${getInstanceSystemId()}/dispatcher`,
        tableNames: [
          'admissionPosition',
          'finalizedPosition',
          'agentNodeProducers',
          'nodeProducers',
          'commands',
          'recordedCommandCheckpoints',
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

it('requires an idle Chain inspection to release a Chain registration', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const release = { serviceName: 'dispatcher', serviceVersion: 1 };
  expect(
    (await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const repoName = `sc_${getInstanceSystemId()}/dispatcher`;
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

serviceTest(
  'dispatches the PartyServer Actor alarm once after schema and activation',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');

    const partyEvents: string[] = [];
    const partyActivation = ServiceActorVersionChain.prototype.onRepoStartup;
    vi.spyOn(
      ServiceActorVersionChain.prototype,
      'onRepoStartup',
    ).mockImplementation(function (this: ServiceActorVersionChain) {
      return Effect.sync(() => {
        expect(
          this.db.select().from(this.schema.connectionLocks).all(),
        ).toEqual([]);
        partyEvents.push('activation');
      }).pipe(Effect.andThen(partyActivation.call(this)));
    });
    const partyStart = ServiceActorVersionChain.prototype.onStart;
    vi.spyOn(ServiceActorVersionChain.prototype, 'onStart').mockImplementation(
      function (this: ServiceActorVersionChain, props) {
        expect(partyEvents).toEqual(['activation']);
        partyEvents.push('start');
        return partyStart.call(this, props);
      },
    );
    const partyAlarm = ServiceActorVersionChain.prototype.onAlarm;
    vi.spyOn(ServiceActorVersionChain.prototype, 'onAlarm').mockImplementation(
      async function (this: ServiceActorVersionChain) {
        expect(partyEvents).toEqual(['activation', 'start']);
        partyEvents.push('alarm');
        await partyAlarm.call(this);
      },
    );
    const chainName = Effect.runSync(
      serviceActorVersionChainNameUtils.makeName({
        systemId: getInstanceSystemId(),
        serviceName: 'reservations',
        serviceVersion: 1,
        actorName: 'operator',
        actorVersion: 1,
        userId: 'lifecycle',
      }),
    );
    const chain = env.SERVICE_ACTOR_VERSION_CHAIN.getByName(chainName);
    await runInDurableObject(chain, (_, { storage }) =>
      storage.setAlarm(Date.now() + 60_000),
    );
    expect(partyEvents).toEqual(['activation']);
    expect(await runDurableObjectAlarm(chain)).toBe(true);
    expect((await chain.awaitStartup()).result._tag).toBe('Success');
    expect(partyEvents).toEqual(['activation', 'start', 'alarm']);

    expect(
      (
        await systemRepo.getRepoRegistrations({
          repoType: 'ServiceActorVersionChain',
        })
      ).result,
    ).toEqual({
      _tag: 'Success',
      success: expect.arrayContaining([
        {
          repoType: 'ServiceActorVersionChain',
          repoName: chainName,
          tableNames: [
            'initialCheckpoint',
            'historyHead',
            'archives',
            'archiveFanoutSubscribers',
            'exposedCommands',
            'commandResolutions',
            'connectionLocks',
          ],
        },
      ]),
    });
  },
);

function readPreflightState(storage: DurableObjectStorage) {
  const { sql, kv } = storage;
  return {
    schema: sql.exec('SELECT sql FROM sqlite_schema ORDER BY name').toArray(),
    migrations: sql.exec('SELECT * FROM applied_migrations').toArray(),
    specs: sql.exec('SELECT * FROM acceptedSystemSpecs').toArray(),
    current: sql.exec('SELECT * FROM currentSystemSpec').toArray(),
    registrations: sql.exec('SELECT * FROM repos').toArray(),
    changes: sql.exec('SELECT total_changes()').one(),
    markers: Array.from(kv.list()),
  };
}

it.each([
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
  [
    USER_BOUND_ACTOR_STORAGE_KEY,
    'actor-user-projection-storage-reset-required',
  ],
])(
  'refuses a pre-adoption catalog lacking %s before accepting a SystemSpec even with no child registrations',
  async (storageKey, code) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const systemId = getInstanceSystemId();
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

    const spec = makeSystemSpec({ system });
    await runInDurableObject(repo, async (incumbent, state) => {
      const { storage } = state;
      expect(storage.sql.exec('SELECT * FROM repos').toArray()).toEqual([]);
      storage.kv.delete(storageKey);
      if (storageKey === SYSTEM_WORKER_STORAGE_LAYOUT_KEY) {
        storage.kv.put(storageKey, 'subscribed-agent-nodes-v1');
      }
      if (storageKey === AGGREGATE_BRANCH_STORAGE_KEY) {
        storage.kv.put('aggregate-branch-resource-paging', true);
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
              `SystemWorker storage requires ${SYSTEM_WORKER_STORAGE_LAYOUT}. SystemRepo reported subscribed-agent-nodes-v1.`,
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

    await evictDurableObject(repo);
    expect((await api.acceptSystemSpec(request)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
  },
);

it('rejects a changed sessionAccess declaration before modifying the serving catalog', async () => {
  const api = new SystemApi(getInstanceSystemId());
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  // Hold the initialization alarm outside the read-only measurement.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
  clock.mockRestore();
  const candidate = { ...structuredClone(spec) };
  const viewer = candidate.aggregates.account?.actorVersions.viewer?.[1];
  if (!viewer) expect.fail('Missing account viewer');
  Object.assign(viewer, { sessionAccess: { aggregateApis: {} } });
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
  await runInDurableObject(repo, (_, { storage }) => {
    expect(readPreflightState(storage)).toEqual(before);
  });
  expect((await repo.getAcceptedSystemSpec()).result).toEqual({
    _tag: 'Success',
    success: spec,
  });
});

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
  await runInDurableObject(repo, async (instance, { storage }) => {
    storage.kv.delete(AGGREGATE_BRANCH_STORAGE_KEY);
    expect(await instance.hasAggregateBranchCheckpointStorage()).toBe(true);
    expect(storage.kv.get(AGGREGATE_BRANCH_STORAGE_KEY)).toBeUndefined();
  });
});

it('attests an unmarked catalog with no owners or affected registrations', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({
    system: makeSystem({ name: system.name, aggregates: {}, services: {} }),
  });
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
  await runInDurableObject(repo, async (instance, { storage }) => {
    storage.kv.delete(SYSTEM_WORKER_STORAGE_LAYOUT_KEY);
    expect(await instance.getSystemWorkerStorageLayout()).toBe(
      SYSTEM_WORKER_STORAGE_LAYOUT,
    );
    expect(storage.kv.get(SYSTEM_WORKER_STORAGE_LAYOUT_KEY)).toBeUndefined();
  });
});

/*
 * 1. Accept a catalog without starting its owners.
 * 2. Install the former layout and check the constructor's refusal.
 * 3. Verify refusal through the API before and after eviction.
 */
it('rejects the former continuation layout before changing the catalog or ledger', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const systemId = getInstanceSystemId();
  const api = new SystemApi(systemId);
  const repo = exports.SystemRepo.getByName('system');
  const request: Parameters<SystemApi['acceptSystemSpec']>[0] = {
    args: [],
    traceContext: null,
  };
  // 1 — Only the test should wake the incompatible Repo after eviction.
  await runInDurableObject(repo, (_, { storage }) => {
    vi.spyOn(storage, 'setAlarm').mockResolvedValueOnce(undefined);
  });
  expect((await api.acceptSystemSpec(request)).result._tag).toBe('Success');

  // 2 — A failed preflight must leave the catalog and ledger intact.
  await runInDurableObject(repo, (_repo, state) => {
    const { storage } = state;
    const catalog = storage.sql
      .exec('SELECT * FROM acceptedSystemSpecs')
      .toArray();
    const ledger = storage.sql
      .exec('SELECT * FROM applied_migrations')
      .toArray();
    storage.kv.delete(ORDINARY_CONTINUATION_STORAGE_KEY);
    storage.kv.put('command-continuation-source', true);

    expect(() => new SystemRepo(state, env)).toThrow(
      'recorded-command-storage-reset-required',
    );
    expect(
      storage.sql.exec('SELECT * FROM acceptedSystemSpecs').toArray(),
    ).toEqual(catalog);
    expect(
      storage.sql.exec('SELECT * FROM applied_migrations').toArray(),
    ).toEqual(ledger);
    expect(storage.kv.get(ORDINARY_CONTINUATION_STORAGE_KEY)).toBeUndefined();
  });

  // 3 — Both the running Repo and a cold start must reject the layout.
  expect((await api.acceptSystemSpec(request)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'recorded-command-storage-reset-required' },
  });
  await evictDurableObject(repo);
  expect((await api.acceptSystemSpec(request)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'recorded-command-storage-reset-required' },
  });
});

it.each([
  'declaration',
  'invalid content',
  'invalid hash',
  'owner-row Agent selections',
  'legacy Aggregate canonical selection',
] as const)(
  'rejects a retained SystemSpec with %s before SystemRepo writes storage',
  async conflict => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const systemId = getInstanceSystemId();
    const repo = exports.SystemRepo.getByName('system');
    const candidate = makeSystemSpec({ system });
    const owner = candidate.services.reservations!;
    const contract = owner.contractVersions.createReservation![1]!;
    const baselineBody =
      conflict === 'declaration'
        ? {
            ...candidate,
            services: {
              ...candidate.services,
              reservations: {
                ...owner,
                contractVersions: {
                  ...owner.contractVersions,
                  createReservation: {
                    ...owner.contractVersions.createReservation,
                    1: { ...contract, resultJsonSchema: { type: 'string' } },
                  },
                },
              },
            },
          }
        : candidate;
    const retainedBody =
      conflict === 'owner-row Agent selections'
        ? JSON.parse(
            JSON.stringify(baselineBody, (key, value) =>
              key === 'selectionSemantics' ? 'owner-rows' : value,
            ),
          )
        : conflict === 'legacy Aggregate canonical selection'
          ? {
              ...baselineBody,
              aggregates: {
                ...baselineBody.aggregates,
                account: { ...baselineBody.aggregates.account, canonical: 1 },
              },
            }
          : baselineBody;
    const baseline = { ...retainedBody, hash: hashSystemSpec(retainedBody) };
    if (conflict === 'owner-row Agent selections') {
      expect(
        candidate.aggregates['agent-account']?.agentVersions[
          'aggregate-expiry'
        ]?.[1]?.selectionSemantics,
      ).toBe('selected-rows');
      expect(baseline.hash).not.toBe(candidate.hash);
    }
    const hash = conflict === 'invalid hash' ? 'a'.repeat(64) : baseline.hash;
    const raw =
      conflict === 'invalid content' ? '{}' : JSON.stringify(baseline);
    const code =
      conflict === 'declaration'
        ? 'system-spec-version-mismatch'
        : 'system-spec-invalid';

    await runInDurableObject(repo, (_repo, state) => {
      const { storage } = state;
      storage.sql.exec(
        'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
        hash,
        raw,
        '[]',
      );
      const catalog = storage.sql
        .exec('SELECT * FROM acceptedSystemSpecs')
        .toArray();
      const ledger = storage.sql
        .exec('SELECT * FROM applied_migrations')
        .toArray();
      const registrations = storage.sql.exec('SELECT * FROM repos').toArray();
      expect(() => new SystemRepo(state, env)).toThrow(code);
      expect(
        storage.sql.exec('SELECT * FROM acceptedSystemSpecs').toArray(),
      ).toEqual(catalog);
      expect(
        storage.sql.exec('SELECT * FROM applied_migrations').toArray(),
      ).toEqual(ledger);
      expect(storage.sql.exec('SELECT * FROM repos').toArray()).toEqual(
        registrations,
      );
    });

    await evictDurableObject(repo);
    const api = new SystemApi(systemId);
    expect(
      (await api.acceptSystemSpec({ args: [], traceContext: null })).result,
    ).toMatchObject({ _tag: 'Failure', failure: { code } });
  },
);

it('attests the serving runtime using the bound Instance catalog', async () => {
  const api = new SystemApi(getInstanceSystemId());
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
      systemId: getInstanceSystemId(),
      versionId: env.ZEROSPIN_VERSION_METADATA?.id ?? null,
      bootstrap: false,
      supportsAggregateBranchCheckpoints: true,
      supportsServiceBranchPaging: true,
      storageLayout: SYSTEM_WORKER_STORAGE_LAYOUT,
      supportsUserBoundActorStorage: true,
      acceptedOwnerReleases: [],
      incumbentSystemSpec: systemSpec,
    },
  });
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
  const api = new SystemApi(getInstanceSystemId());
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
});

it('inspects a fresh bootstrap without provisioning it before acceptance', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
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

    await runInDurableObject(repo, async (systemRepo, { storage }) => {
      storage.sql.exec(
        'INSERT INTO acceptedSystemSpecs (hash, spec, ownerReleases) VALUES (?, ?, ?)',
        retained.hash,
        JSON.stringify(retained),
        '[]',
      );
      const catalog = storage.sql
        .exec('SELECT * FROM acceptedSystemSpecs')
        .toArray();
      const ledger = storage.sql
        .exec('SELECT * FROM applied_migrations')
        .toArray();
      const registrations = storage.sql.exec('SELECT * FROM repos').toArray();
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
      expect(
        storage.sql.exec('SELECT * FROM acceptedSystemSpecs').toArray(),
      ).toEqual(catalog);
      expect(
        storage.sql.exec('SELECT * FROM applied_migrations').toArray(),
      ).toEqual(ledger);
      expect(storage.sql.exec('SELECT * FROM repos').toArray()).toEqual(
        registrations,
      );
    });
  },
);

it('publishes a compatible Service build and preserves started execution across eviction', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  const release = { serviceName: 'dispatcher', serviceVersion: 1 };
  const first = {
    ...release,
    specHash: spec.hash,
    buildId: 'build-1',
    previousBuildId: null,
  };
  const second = { ...first, buildId: 'build-2', previousBuildId: 'build-1' };
  const alice = { ...release, serviceIndex: 1 };
  const bob = { ...release, serviceIndex: 2 };

  expect((await repo.acceptServiceBuild(first)).result._tag).toBe('Failure');
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
  expect(
    (await repo.acceptServiceBuild({ ...first, serviceName: 'reservations' }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-build-external-operations-unsupported' },
  });
  expect(
    (
      await repo.readAcceptedServiceBuild({
        serviceName: 'reservations',
        serviceVersion: 1,
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(
    (await repo.acceptServiceBuild({ ...first, serviceName: 'unknown' })).result
      ._tag,
  ).toBe('Failure');
  expect((await repo.readAcceptedServiceBuild(release)).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  expect((await repo.acceptServiceBuild(first)).result).toEqual({
    _tag: 'Success',
    success: 'build-1',
  });
  expect((await repo.startServiceExecution(alice)).result).toEqual({
    _tag: 'Success',
    success: 'build-1',
  });
  expect((await repo.getServiceExecutionBuild(bob)).result).toEqual({
    _tag: 'Success',
    success: null,
  });

  expect((await repo.acceptServiceBuild(second)).result).toEqual({
    _tag: 'Success',
    success: 'build-2',
  });
  await evictDurableObject(repo);
  expect((await repo.acceptServiceBuild(second)).result).toEqual({
    _tag: 'Success',
    success: 'build-2',
  });
  expect(
    (await repo.acceptServiceBuild({ ...second, buildId: 'stale' })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-build-acceptance-conflict' },
  });
  expect((await repo.readAcceptedServiceBuild(release)).result).toEqual({
    _tag: 'Success',
    success: 'build-2',
  });
  expect((await repo.startServiceExecution(alice)).result).toEqual({
    _tag: 'Success',
    success: 'build-1',
  });
  expect((await repo.getServiceExecutionBuild(alice)).result).toEqual({
    _tag: 'Success',
    success: 'build-1',
  });
  expect(
    (await repo.startServiceExecution({ ...alice, serviceVersion: 2 })).result
      ._tag,
  ).toBe('Failure');
  expect(
    (await repo.getServiceExecutionBuild({ ...alice, serviceVersion: 2 }))
      .result._tag,
  ).toBe('Failure');
  expect((await repo.startServiceExecution(bob)).result).toEqual({
    _tag: 'Success',
    success: 'build-2',
  });
});

it('rejects unfinished Agent initialization without a matching catalog before writes', async () => {
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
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
  const repo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  expect((await repo.registerSystemSpec({ spec })).result._tag).toBe('Success');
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

it('freezes exact owner Worker pins at SystemSpec acceptance', async () => {
  const spec = makeSystemSpec({ system });
  const repo = exports.SystemRepo.getByName('system');
  const pin = {
    systemId: getInstanceSystemId(),
    release: { serviceName: 'reservations', serviceVersion: 1 },
    specHash: spec.hash,
    versionId: 'accepted-worker-version',
  };
  expect(
    (await repo.registerSystemSpec({ spec, ownerReleases: [pin] })).result._tag,
  ).toBe('Success');
  await evictDurableObject(repo);
  expect((await repo.preflightDeployment(spec)).result).toEqual({
    _tag: 'Success',
    success: { acceptedOwnerReleases: [pin], incumbentSystemSpec: spec },
  });
  expect(
    (
      await repo.registerSystemSpec({
        spec,
        ownerReleases: [{ ...pin, versionId: 'replacement-worker-version' }],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'zerospin-owner-release-pin-conflict' },
  });
  expect((await repo.preflightDeployment(spec)).result).toEqual({
    _tag: 'Success',
    success: { acceptedOwnerReleases: [pin], incumbentSystemSpec: spec },
  });
});

it('retains complete SystemSpecs, retries the current hash, and refuses to reselect retired Agents', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  // Keep the native alarm pending during eviction and read-only inspection.
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  clock.mockRestore();
  await evictDurableObject(systemRepo);
  await runInDurableObject(systemRepo, async ({ db, schema }, { storage }) => {
    expect(storage.kv.get(PENDING_OWNER_INITIALIZATION)).toEqual({
      hash: spec.hash,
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
    storage.sql
      .exec(`CREATE TRIGGER spec_no_insert BEFORE INSERT ON acceptedSystemSpecs BEGIN
      SELECT RAISE(ABORT, 'equal acceptance inserted a snapshot'); END`);
    storage.sql
      .exec(`CREATE TRIGGER spec_no_update BEFORE UPDATE ON acceptedSystemSpecs BEGIN
      SELECT RAISE(ABORT, 'equal acceptance updated a snapshot'); END`);
    storage.sql
      .exec(`CREATE TRIGGER spec_no_delete BEFORE DELETE ON acceptedSystemSpecs BEGIN
      SELECT RAISE(ABORT, 'equal acceptance deleted a snapshot'); END`);
  });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  await runInDurableObject(systemRepo, (_, { storage }) => {
    storage.sql.exec('DROP TRIGGER spec_no_insert');
    storage.sql.exec('DROP TRIGGER spec_no_update');
    storage.sql.exec('DROP TRIGGER spec_no_delete');
  });
  const omitted = makeSystemSpec({
    system: makeSystem({ name: system.name, aggregates: {} }),
  });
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
  expect(
    (
      await env.SERVICE_CHAIN.getByName(
        `sc_${getInstanceSystemId()}/dispatcher`,
      ).awaitStartup()
    ).result._tag,
  ).toBe('Success');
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
  const note = makeModelVersion(
    defineModel({ name: 'largeNote', abbreviation: 'lnote' }),
    {
      version: 1,
      attributes: { body: primitives.json({ schema: largeText }) },
      indexes: [],
    },
  );
  const queries = makeQueryDbVersion({ models: { largeNote: note } });
  const viewer = makeServiceActorRelease(
    { name: 'viewer' },
    {
      version: 1,
      db: queries,
      exposedModels: { largeNote: note },
      authentication: {
        credentialsSchema: Schema.Literal('viewer'),
        claimsSchema: Schema.Struct({ note: largeText }),
        authenticate: () => Effect.succeed({ userId: 'viewer', note: 'large' }),
      },
      selections: { largeNote: queries.findMany(note) },
    },
  );
  const definition = { name: 'large-declarations' } as const;
  const models = { largeNote: note };
  const actors = { viewer };
  const first = makeServiceRelease(definition, { version: 1, models, actors });
  const child = (version: number) =>
    makeServiceRelease(definition, {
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
  const spec = makeSystemSpec({ system });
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
  Reflect.set(agent, 'wakeRules', {});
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

it('rejects malformed metadata and mismatching content hashes without accepting a snapshot', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  const owner = spec.services.reservations;
  const service = owner?.releases[1];
  if (owner === undefined || service === undefined) {
    throw new Error('Expected Service release');
  }
  for (const queries of [{}, { retiredQuery: {} }]) {
    const input = {
      ...spec,
      services: {
        reservations: { ...owner, releases: { 1: { ...service, queries } } },
      },
    };
    expect(
      (await systemRepo.registerSystemSpec({ spec: input })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
  }
  for (const release of [
    { ...service, models: { ...service.models, reservation: 99 } },
    { ...service, actors: { ...service.actors, operator: 99 } },
  ]) {
    const body = {
      ...spec,
      services: {
        ...spec.services,
        reservations: { ...owner, releases: { 1: release } },
      },
    };
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: { ...body, hash: hashSystemSpec(body) },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-invalid' },
    });
  }
  expect(
    (
      await systemRepo.registerSystemSpec({
        spec: { ...spec, systemName: 'changed' },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'system-spec-hash-mismatch' },
  });
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(db.select().from(schema.acceptedSystemSpecs).all()).toEqual([]);
  });
});

it('compares historical model, contract, Actor and release-binding facts against every retained snapshot atomically', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({
    system: makeSystem({
      name: system.name,
      aggregates: {},
      services: { reservations: system.services.reservations },
    }),
  });
  const owner = spec.services.reservations;
  const service = owner?.releases[1];
  const actorVersion = service?.actors.operator;
  const actor =
    actorVersion === undefined
      ? undefined
      : owner?.actorVersions.operator?.[actorVersion];
  const modelVersion = service?.models.reservation;
  const model =
    modelVersion === undefined
      ? undefined
      : owner?.modelVersions.reservation?.[modelVersion];
  const contract = owner?.contractVersions.createReservation?.[1];
  if (
    owner === undefined ||
    service === undefined ||
    actor === undefined ||
    model === undefined ||
    actorVersion === undefined ||
    modelVersion === undefined ||
    contract === undefined
  ) {
    throw new Error('Expected Service, contract and Actor metadata');
  }
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const omitted = makeSystemSpec({
    system: makeSystem({ name: system.name, aggregates: {} }),
  });
  expect(
    (await systemRepo.registerSystemSpec({ spec: omitted })).result._tag,
  ).toBe('Success');
  const changedContractBody = {
    ...spec,
    services: {
      ...spec.services,
      reservations: {
        ...owner,
        releases: { 3: { ...service, version: 3 } },
        contractVersions: {
          ...owner.contractVersions,
          createReservation: {
            ...owner.contractVersions.createReservation,
            1: { ...contract, resultJsonSchema: { type: 'string' } },
          },
        },
      },
    },
  };
  const changedActorBody = {
    ...spec,
    services: {
      ...spec.services,
      reservations: {
        ...owner,
        releases: { 3: { ...service, version: 3 } },
        actorVersions: {
          ...owner.actorVersions,
          operator: {
            ...owner.actorVersions.operator,
            [actorVersion]: {
              ...actor,
              authentication: {
                ...actor.authentication,
                claimsJsonSchema: { type: 'string' },
              },
            },
          },
        },
      },
    },
  };
  const changedModelBody = {
    ...spec,
    services: {
      ...spec.services,
      reservations: {
        ...owner,
        releases: { 3: { ...service, version: 3, actors: {} } },
        modelVersions: {
          ...owner.modelVersions,
          reservation: {
            ...owner.modelVersions.reservation,
            [modelVersion]: {
              ...model,
              indexes: [
                ...model.indexes,
                { name: 'changed_reservation_id', columns: ['id'] },
              ],
            },
          },
        },
      },
    },
  };
  const changedActorBindingBody = {
    ...spec,
    services: {
      ...spec.services,
      reservations: {
        ...owner,
        actorVersions: {
          ...owner.actorVersions,
          operator: {
            ...owner.actorVersions.operator,
            3: { ...actor, version: 3 },
          },
        },
        releases: {
          1: { ...service, actors: { ...service.actors, operator: 3 } },
        },
      },
    },
  };
  const { createReservation: _createSystemGrant, ...remainingSystemGrants } =
    service.system;
  const changedGrantBody = {
    ...spec,
    services: {
      ...spec.services,
      reservations: {
        ...owner,
        releases: { 1: { ...service, system: remainingSystemGrants } },
      },
    },
  };
  for (const body of [
    changedContractBody,
    changedActorBody,
    changedModelBody,
    changedActorBindingBody,
    changedGrantBody,
  ]) {
    const candidate = { ...body, hash: hashSystemSpec(body) };
    expect(
      (await systemRepo.registerSystemSpec({ spec: candidate })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
  }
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
  const nextBody = {
    ...spec,
    services: {
      ...spec.services,
      reservations: {
        ...owner,
        releases: {
          3: { ...service, version: 3, system: remainingSystemGrants },
        },
      },
    },
  };
  const next = { ...nextBody, hash: hashSystemSpec(nextBody) };
  expect(
    (await systemRepo.registerSystemSpec({ spec: next })).result._tag,
  ).toBe('Success');
  expect(next.services.reservations.releases[3].actors.operator).toBe(
    actorVersion,
  );
  expect(
    next.services.reservations.actorVersions.operator?.[actorVersion],
  ).toEqual(actor);
  expect(next.services.reservations.releases[3].contracts).toEqual(
    service.contracts,
  );
});

it('gates physical registration by hash and records Aggregate membership during activation', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const spec = makeSystemSpec({ system });
  const registration: IRepoRegistration = {
    repoType: 'AggregateChain',
    repoName: `ac_${getInstanceSystemId()}/acc_spec/account`,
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
  const aggregateChain = exports.AggregateChain.getByName(
    registration.repoName,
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

it('issues hash-only tickets for both Actor families and validates before generating a secret', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  const candidate = makeSystemSpec({
    system: makeSystem({ name: 'other-candidate', aggregates: {} }),
  });
  expect(
    (await systemRepo.registerSystemSpec({ spec: candidate })).result._tag,
  ).toBe('Success');
  const randomBeforeAcceptance = vi.spyOn(crypto, 'getRandomValues');
  for (const [admission, code] of [
    [aggregateActorAdmission, 'system-spec-not-accepted'],
    [serviceActorAdmission, 'system-spec-not-accepted'],
  ] as const) {
    expect(
      (await systemRepo.createSessionWebSocketTicket({ admission })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
  }
  expect(
    randomBeforeAcceptance.mock.calls.filter(
      ([bytes]) => bytes?.byteLength === 32,
    ),
  ).toEqual([]);
  randomBeforeAcceptance.mockRestore();
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(db.select().from(schema.sessionWebSocketTickets).all()).toEqual([]);
  });
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const issued: {
    ticket: string;
    admission: ISessionAdmission;
    startedAt: number;
    endedAt: number;
  }[] = [];
  for (const admission of [aggregateActorAdmission, serviceActorAdmission]) {
    const startedAt = Date.now();
    const reply = await systemRepo.createSessionWebSocketTicket({ admission });
    if (reply.result._tag !== 'Success') {
      throw new Error('Expected a ticket for the authored admission');
    }
    issued.push({
      ticket: reply.result.success,
      admission,
      startedAt,
      endedAt: Date.now(),
    });
  }
  const retained = await runInDurableObject(
    systemRepo,
    async ({ db, schema }, { storage }) => {
      expect(
        storage.sql
          .exec<{ name: string; type: string; notnull: number; pk: number }>(
            'PRAGMA table_info(sessionWebSocketTickets)',
          )
          .toArray()
          .map(({ name, type, notnull, pk }) => ({ name, type, notnull, pk })),
      ).toEqual([
        { name: 'ticketHash', type: 'TEXT', notnull: 1, pk: 0 },
        { name: 'sessionFamily', type: 'TEXT', notnull: 1, pk: 0 },
        { name: 'admission', type: 'TEXT', notnull: 1, pk: 0 },
        { name: 'expiresAt', type: 'INTEGER', notnull: 1, pk: 0 },
      ]);
      const indexes = storage.sql
        .exec<{ name: string; unique: number }>(
          'PRAGMA index_list(sessionWebSocketTickets)',
        )
        .toArray();
      expect(indexes).toHaveLength(1);
      expect(indexes[0]?.unique).toBe(1);
      expect(
        storage.sql
          .exec<{ name: string }>(`PRAGMA index_info('${indexes[0]?.name}')`)
          .toArray()
          .map(column => column.name),
      ).toEqual(['ticketHash']);
      const rows = db
        .select()
        .from(schema.sessionWebSocketTickets)
        .orderBy(schema.sessionWebSocketTickets.ticketHash)
        .all();
      expect(rows).toHaveLength(2);
      for (const { ticket, admission, startedAt, endedAt } of issued) {
        expect(ticket).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        const digest = await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(ticket),
        );
        const ticketHash = btoa(String.fromCharCode(...new Uint8Array(digest)))
          .replaceAll('+', '-')
          .replaceAll('/', '_')
          .replaceAll('=', '');
        const row = rows.find(row => row.ticketHash === ticketHash);
        const decoded = Effect.runSync(
          systemRepoDbConfig.tables.sessionWebSocketTickets.decodeRow(row),
        );
        expect(decoded).toEqual({
          ticketHash,
          sessionFamily: sessionAdmissionFamily(admission),
          admission,
          expiresAt: expect.any(Date),
        });
        expect(decoded.expiresAt.getTime()).toBeGreaterThanOrEqual(
          startedAt + 30_000,
        );
        expect(decoded.expiresAt.getTime()).toBeLessThanOrEqual(
          endedAt + 30_000,
        );
        expect(JSON.stringify(rows)).not.toContain(ticket);
        expect(decoded.admission).not.toHaveProperty('sessionName');
        expect(decoded.admission).not.toHaveProperty('actorName');
        expect(decoded.admission).not.toHaveProperty('actorVersion');
        expect(decoded.admission).not.toHaveProperty('agentName');
        expect(decoded.admission).not.toHaveProperty('agentVersion');
        expect(decoded.admission).not.toHaveProperty('origin');
      }
      return rows;
    },
  );
  const random = vi.spyOn(crypto, 'getRandomValues');
  const repeatedIdentity = { ...serviceActorAdmission, actorName: 'operator' };
  expect(
    (
      await systemRepo.createSessionWebSocketTicket({
        admission: repeatedIdentity,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-websocket-admission-invalid' },
  });
  const invalid: readonly { admission: unknown; code: string }[] = [
    {
      admission: {
        ...serviceActorAdmission,
        serviceSessionLock: {
          ...serviceActorAdmission.serviceSessionLock,
          sessionName: '',
        },
      },
      code: 'session-websocket-admission-invalid',
    },
    {
      admission: { ...serviceActorAdmission, claims: { userId: 'one' } },
      code: 'session-websocket-admission-invalid',
    },
    {
      admission: {
        ...serviceActorAdmission,
        claims: { department: 'tickets' },
      },
      code: 'session-websocket-admission-invalid',
    },
    {
      admission: { ...aggregateActorAdmission, aggregateId: 'acc_different' },
      code: 'session-websocket-admission-invalid',
    },
    {
      admission: {
        ...aggregateActorAdmission,
        origin: {
          ...aggregateActorAdmission.aggregateSessionLock.origin,
          claims: aggregateActorAdmission.claims,
        },
      },
      code: 'session-websocket-admission-invalid',
    },
    {
      admission: {
        ...serviceActorAdmission,
        serviceSessionLock: {
          ...serviceActorAdmission.serviceSessionLock,
          contracts: {
            ...serviceActorAdmission.serviceSessionLock.contracts,
            createReservation: {
              commandName: 'createReservation',
              version: 2,
            },
          },
        },
      },
      code: 'service-session-lock-unsupported',
    },
  ];
  for (const { admission, code } of invalid) {
    // Malformed wire input reaches the typed RPC boundary without casting it into an admitted domain value.
    const rejected = await Reflect.apply(
      systemRepo.createSessionWebSocketTicket,
      systemRepo,
      [{ admission }],
    );
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
  }
  await runInDurableObject(systemRepo, ({ db, schema }) => {
    expect(
      db
        .select()
        .from(schema.sessionWebSocketTickets)
        .orderBy(schema.sessionWebSocketTickets.ticketHash)
        .all(),
    ).toEqual(retained);
  });
  expect(
    random.mock.calls.filter(([bytes]) => bytes?.byteLength === 32),
  ).toEqual([]);
});

it('rolls back expiry cleanup with failed issuance and spends a retained ticket once after reconstruction', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const admission: ISessionAdmission = {
    ...serviceActorAdmission,
    nodeId: 'node_ticket_actor',
  };
  const issue = async () => {
    const reply = await systemRepo.createSessionWebSocketTicket({ admission });
    if (reply.result._tag !== 'Success') {
      throw new Error('Expected a ticket for the authored admission');
    }
    return reply.result.success;
  };
  await issue();
  const expiredHash = await runInDurableObject(
    systemRepo,
    ({ db, schema }) =>
      db.select().from(schema.sessionWebSocketTickets).get()?.ticketHash,
  );
  if (expiredHash === undefined) {
    throw new Error('Expected the first retained ticket');
  }
  const liveTicket = await issue();
  const before = await runInDurableObject(
    systemRepo,
    ({ db, schema }, { storage }) => {
      storage.sql.exec(
        'UPDATE sessionWebSocketTickets SET expiresAt = ? WHERE ticketHash = ?',
        Date.now() - 1,
        expiredHash,
      );
      const rows = db
        .select()
        .from(schema.sessionWebSocketTickets)
        .orderBy(schema.sessionWebSocketTickets.ticketHash)
        .all();
      storage.sql
        .exec(`CREATE TRIGGER ticket_insert_failure BEFORE INSERT ON sessionWebSocketTickets BEGIN
      SELECT RAISE(ABORT, 'ticket insertion failed after expiry cleanup'); END`);
      return rows;
    },
  );
  await runInDurableObject(systemRepo, async repo => {
    await expect(
      repo.createSessionWebSocketTicket({ admission }),
    ).rejects.toThrow('Failed query: insert into "sessionWebSocketTickets"');
  });
  await runInDurableObject(systemRepo, ({ db, schema }, { storage }) => {
    expect(
      db
        .select()
        .from(schema.sessionWebSocketTickets)
        .orderBy(schema.sessionWebSocketTickets.ticketHash)
        .all(),
    ).toEqual(before);
    storage.sql.exec('DROP TRIGGER ticket_insert_failure');
  });
  await issue();
  await runInDurableObject(systemRepo, async ({ db, schema }) => {
    const rows = db.select().from(schema.sessionWebSocketTickets).all();
    expect(rows).toHaveLength(2);
    expect(rows.some(row => row.ticketHash === expiredHash)).toBe(false);
    expect(
      (
        await config.managedRuntime.runPromise(
          consumeSessionWebSocketTicket({
            db,
            ticket: liveTicket,
            sessionFamily: 'aggregate',
          }).pipe(makeWorkerRpcEnvelope),
        )
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-session-websocket-ticket-invalid' },
    });
    expect(db.select().from(schema.sessionWebSocketTickets).all()).toEqual(
      rows,
    );
  });
  await evictDurableObject(systemRepo);
  await runInDurableObject(systemRepo, async ({ db, schema }) => {
    const replies = await Promise.all(
      [1, 2].map(() =>
        config.managedRuntime.runPromise(
          consumeSessionWebSocketTicket({
            db,
            ticket: liveTicket,
            sessionFamily: 'service',
          }).pipe(makeWorkerRpcEnvelope),
        ),
      ),
    );
    expect(replies.map(reply => reply.result._tag).sort()).toEqual([
      'Failure',
      'Success',
    ]);
    expect(
      replies.find(reply => reply.result._tag === 'Success')?.result,
    ).toEqual({ _tag: 'Success', success: admission });
    expect(
      replies.find(reply => reply.result._tag === 'Failure')?.result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-session-websocket-ticket-invalid' },
    });
    expect(db.select().from(schema.sessionWebSocketTickets).all()).toHaveLength(
      1,
    );
  });
  await evictDurableObject(systemRepo);
  await runInDurableObject(systemRepo, async ({ db }) => {
    expect(
      (
        await config.managedRuntime.runPromise(
          consumeSessionWebSocketTicket({
            db,
            ticket: liveTicket,
            sessionFamily: 'service',
          }).pipe(makeWorkerRpcEnvelope),
        )
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-session-websocket-ticket-invalid' },
    });
  });
});

it('burns tickets at their exact deadline and before rejecting malformed or mismatched retained admissions', async () => {
  const systemRepo = exports.SystemRepo.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  const issue = async () => {
    const reply = await systemRepo.createSessionWebSocketTicket({
      admission: serviceActorAdmission,
    });
    if (reply.result._tag !== 'Success') {
      throw new Error('Expected a ticket for the authored admission');
    }
    return reply.result.success;
  };
  const deadlineTicket = await issue();
  await runInDurableObject(systemRepo, async ({ db, schema }, { storage }) => {
    const deadline = Date.now() + 1_000;
    storage.sql.exec(
      'UPDATE sessionWebSocketTickets SET expiresAt = ?',
      deadline,
    );
    const clock = vi.spyOn(Date, 'now').mockReturnValue(deadline);
    try {
      expect(
        (
          await config.managedRuntime.runPromise(
            consumeSessionWebSocketTicket({
              db,
              ticket: deadlineTicket,
              sessionFamily: 'service',
            }).pipe(makeWorkerRpcEnvelope),
          )
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-session-websocket-ticket-invalid' },
      });
      expect(db.select().from(schema.sessionWebSocketTickets).all()).toEqual(
        [],
      );
    } finally {
      clock.mockRestore();
    }
  });
  for (const { retainedAdmission, code } of [
    { retainedAdmission: '{', code: 'session-websocket-ticket-row-invalid' },
    {
      retainedAdmission: JSON.stringify({
        ...serviceActorAdmission,
        unrecognized: true,
      }),
      code: 'session-websocket-ticket-row-invalid',
    },
    {
      retainedAdmission: JSON.stringify(aggregateActorAdmission),
      code: 'service-session-websocket-ticket-invalid',
    },
  ]) {
    const ticket = await issue();
    await runInDurableObject(
      systemRepo,
      async ({ db, schema }, { storage }) => {
        storage.sql.exec(
          'UPDATE sessionWebSocketTickets SET admission = ?',
          retainedAdmission,
        );
        const retained = db.select().from(schema.sessionWebSocketTickets).all();
        expect(
          (
            await config.managedRuntime.runPromise(
              consumeSessionWebSocketTicket({
                db,
                ticket,
                sessionFamily: 'aggregate',
              }).pipe(makeWorkerRpcEnvelope),
            )
          ).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'aggregate-session-websocket-ticket-invalid' },
        });
        expect(db.select().from(schema.sessionWebSocketTickets).all()).toEqual(
          retained,
        );
        expect(
          (
            await config.managedRuntime.runPromise(
              consumeSessionWebSocketTicket({
                db,
                ticket,
                sessionFamily: 'service',
              }).pipe(makeWorkerRpcEnvelope),
            )
          ).result,
        ).toMatchObject({ _tag: 'Failure', failure: { code } });
        expect(db.select().from(schema.sessionWebSocketTickets).all()).toEqual(
          [],
        );
        expect(
          (
            await config.managedRuntime.runPromise(
              consumeSessionWebSocketTicket({
                db,
                ticket,
                sessionFamily: 'service',
              }).pipe(makeWorkerRpcEnvelope),
            )
          ).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'service-session-websocket-ticket-invalid' },
        });
      },
    );
  }
});
