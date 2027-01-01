import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IRpcEnvelope } from '@zerospin/logger';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import { getServiceVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { ServiceChain } from '@zerospin/system-worker/ServiceChain/ServiceChain';
import { getServiceVersionRepo } from '@zerospin/system-worker/ServiceVersionRepo/getServiceVersionRepo';
import { serviceVersionRepoNameUtils } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoName';
import { SystemRepo } from '@zerospin/system-worker/SystemRepo/SystemRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { listPinnedOwnerReleases } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';
import { reservationsV1 } from '../../../../packages/system-worker/tests/service-publication/reservationsV1.ts';

import { createReservationV2, reservationsV2 } from './reservationsV2.ts';
import { pinnedOlderConfig, system } from './system.ts';

const credential = 'hosted-rebuild';
const holdOriginals = 'pause-service-originals';
const holdTail = 'pause-service-replay';
const holdPublication = 'pause-service-publication';

declare global {
  namespace Cloudflare {
    interface Env {
      REBUILD_TEST_CATALOG: DurableObjectNamespace<SystemRepo>;
      REBUILD_TEST_REPO: Env['SERVICE_VERSION_REPO'];
    }
  }
}
const key = { systemId: getInstanceSystemId(), serviceName: 'reservations' };
const older = makeSystemSpec({ system: pinnedOlderConfig().system });
const spec = makeSystemSpec({ system });
const queries = makeQueryDbVersion({ models: reservationsV1.models });
const selection = queries.findMany(reservationV1, {
  columns: { id: true, expiresAt: true },
  orderBy: { id: 'asc' },
});

afterEach(async () => {
  delete env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
  await env.PINNED_PROVIDER.delete(holdOriginals);
  await env.PINNED_PROVIDER.delete(holdTail);
  await env.PINNED_PROVIDER.delete(holdPublication);
  vi.restoreAllMocks();
  await reset();
});

interface IHostedRebuildFixture {
  source: Effect.Success<ReturnType<typeof getServiceChain>>;
  history(
    serviceVersion: number,
  ): Promise<Effect.Success<ReturnType<typeof getServiceVersionChain>>>;
  rows(tableName: string): Promise<IRepoTableData['rows']>;
  deliverChainWork(): Promise<void>;
  deploy(input: unknown): ReturnType<SystemRepo['hostedDeployment']>;
  beginSuccessor(): Promise<() => ReturnType<SystemRepo['hostedDeployment']>>;
  interruptEnrollment(): Promise<
    () => ReturnType<SystemRepo['hostedDeployment']>
  >;
  preflight: SystemRepo['preflightDeployment'];
  catalogRows(): unknown;
  rebuiltRepo: ReturnType<Cloudflare.Env['REBUILD_TEST_REPO']['getByName']>;
}

async function withV1(
  scenario: (fixture: IHostedRebuildFixture) => Promise<void>,
) {
  const owners = listPinnedOwnerReleases();
  const modules = owners.map(({ release }) => ({
    release,
    buildSha256: 'a'.repeat(64),
  }));
  const pins = owners.map(({ versionId }, index) => ({
    ...modules[index]!,
    installationId: crypto.randomUUID(),
    versionId,
    namespaceIds: { Repo: 'owner' },
  }));
  env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY = credential;
  await env.PINNED_PROVIDER.put(holdTail, '');
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  const onAlarm = ServiceChain.prototype.onAlarm;
  using _automaticAlarm = vi
    .spyOn(ServiceChain.prototype, 'onAlarm')
    .mockResolvedValue(undefined);
  const first = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
  const next = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };

  return runInDurableObject(
    env.REBUILD_TEST_CATALOG.getByName('system'),
    async (_, state) => {
      const source = await Effect.runPromise(getServiceChain({ key }));
      const history = (serviceVersion: number) =>
        Effect.runPromise(
          getServiceVersionChain({ key: { ...key, serviceVersion } }),
        );
      async function rows(tableName: string) {
        const { result }: IRpcEnvelope<IRepoTableData> =
          await source.getRepoTableRows({ tableName });
        if (result._tag === 'Failure') {
          expect.fail(JSON.stringify(result.failure));
        }
        return result.success.rows;
      }
      const catalog = new SystemRepo(state, env);
      const deploy = (input: unknown) =>
        catalog.hostedDeployment(credential, input);
      await deploy({
        action: 'begin',
        ...first,
        expectedServingOrder: 0,
        expectedCatalogOrder: 0,
        spec: older,
        modules: modules.slice(0, 1),
      });
      const serving = await deploy({
        action: 'commit',
        ...first,
        pins: pins.slice(0, 1),
      });
      expect(serving).toMatchObject({
        outcome: 'activated',
        servingOrder: 1,
      });

      async function beginSuccessor() {
        await deploy({
          action: 'begin',
          ...next,
          expectedServingOrder: 1,
          expectedCatalogOrder: 1,
          spec,
          modules,
        });
        const commit = { action: 'commit', ...next, pins };
        return () => deploy(commit);
      }

      async function interruptEnrollment() {
        const commit = await beginSuccessor();
        const enroll = ServiceChain.prototype.enrollServiceReleases;
        using interruption = vi
          .spyOn(ServiceChain.prototype, 'enrollServiceReleases')
          .mockImplementationOnce(async function (this: ServiceChain, request) {
            const applied = await enroll.call(this, request);
            expect(applied.result).toMatchObject({ success: next });
            throw new Error('Lost rebuild enrollment reply');
          });
        await expect(commit()).rejects.toThrow('Lost rebuild enrollment reply');
        expect(interruption).toHaveBeenCalledTimes(1);
        return commit;
      }
      const rebuiltRepo = env.REBUILD_TEST_REPO.getByName(
        Effect.runSync(
          serviceVersionRepoNameUtils.makeName({ ...key, serviceVersion: 2 }),
        ),
      );
      await scenario({
        source,
        history,
        rows,
        deliverChainWork: () =>
          runInDurableObject(source, chain => onAlarm.call(chain)),
        deploy,
        beginSuccessor,
        interruptEnrollment,
        preflight: candidate => catalog.preflightDeployment(candidate),
        catalogRows: () => ({
          accepted: catalog.db
            .select()
            .from(catalog.schema.acceptedSystemSpecs)
            .orderBy(catalog.schema.acceptedSystemSpecs.hash)
            .all(),
          registrations: catalog.db
            .select()
            .from(catalog.schema.repos)
            .orderBy(catalog.schema.repos.repoName)
            .all(),
          writes: state.storage.sql.exec('SELECT total_changes()').one(),
        }),
        rebuiltRepo,
      });
    },
  );
}

it('keeps a zero rebuild enrollment after a later V1 write', () =>
  withV1(async ({ history, rows, interruptEnrollment, rebuiltRepo }) => {
    const commit = await interruptEnrollment();
    expect(await rows('replaySubscribers')).toContainEqual(
      expect.objectContaining({
        serviceVersion: 2,
        initializationThroughIndex: 0,
        acknowledgedServiceIndex: 0,
      }),
    );
    const v1Client = getNativeSystemApi(key.systemId);
    expect(
      await Effect.runPromise(
        v1Client.executeServiceCommand(reservationsV1, {
          contractName: 'createReservation',
          payload: { reservationId: 'rsv_later', expiresAt: 60_000 },
        }),
      ),
    ).toMatchObject({ _tag: 'Success', success: null });
    expect(await commit()).toMatchObject({
      outcome: 'activated',
      servingOrder: 2,
    });
    expect(await rows('replaySubscribers')).toContainEqual(
      expect.objectContaining({
        serviceVersion: 2,
        initializationThroughIndex: 0,
      }),
    );
    const rebuilt = await history(2);
    expect(
      (await rebuilt.getEvaluatedCommand({ serviceIndex: 1 })).result,
    ).toEqual({ _tag: 'Success', success: null });
    await evictDurableObject(rebuiltRepo);
    const v2Client = getNativeSystemApi(key.systemId);
    expect(
      await Effect.runPromise(
        v2Client.executeServiceQuery({
          serviceName: key.serviceName,
          serviceVersion: 2,
          query: selection,
        }),
      ),
    ).toEqual([]);
  }));

it('publishes exactly the enrolled rebuild prefix after interrupted materialization and publication', () =>
  withV1(
    async ({
      source,
      history,
      rows,
      deliverChainWork,
      deploy,
      interruptEnrollment,
      rebuiltRepo,
    }) => {
      const watermark = 2;
      const prefix = { serviceIndex: 1 };
      const v1Client = getNativeSystemApi(key.systemId);
      const v1Outcome = await Effect.runPromise(
        v1Client.executeServiceCommand(reservationsV1, {
          contractName: 'createReservation',
          payload: { reservationId: 'rsv_expired', expiresAt: -1 },
        }),
      );
      expect(v1Outcome).toMatchObject({ _tag: 'Success', success: null });
      await env.PINNED_PROVIDER.put(holdOriginals, '');
      const admission = await source.admitDirectCommand({
        command: {
          serviceName: key.serviceName,
          serviceVersion: 1,
          commandName: 'createReservation',
          contractVersion: 1,
          origin: 'direct',
          payload: JSON.stringify({
            reservationId: 'rsv_initial',
            expiresAt: 60_000,
          }),
        },
      });
      expect(admission.result).toMatchObject({
        success: { serviceIndex: watermark },
      });
      expect(await rows('finalizedPosition')).toMatchObject([{ lastIndex: 1 }]);

      const commit = await interruptEnrollment();
      expect(await rows('replaySubscribers')).toContainEqual(
        expect.objectContaining({
          serviceVersion: 2,
          initializationThroughIndex: watermark,
          acknowledgedServiceIndex: 0,
        }),
      );
      expect(await deploy({ action: 'read' })).toMatchObject({
        servingOrder: 1,
      });

      const predecessorPending =
        /predecessor has not published|service-predecessor-history-missing/;
      await expect(commit()).rejects.toThrow(predecessorPending);
      const v2Repo = await Effect.runPromise(
        getServiceVersionRepo({ key: { ...key, serviceVersion: 2 } }),
      );
      const earlyPull = await Effect.runPromise(
        Effect.tryPromise(() => v2Repo.catchupCommands(watermark)).pipe(
          Effect.result,
        ),
      );
      expect(earlyPull._tag).toBe('Failure');
      if (earlyPull._tag === 'Success') {
        expect.fail('The early pull bypassed rebuild initialization');
      }
      expect(String(earlyPull.failure.cause)).toMatch(predecessorPending);
      expect(await deploy({ action: 'read' })).toMatchObject({
        servingOrder: 1,
      });

      const later = await source.admitDirectCommand({
        command: {
          serviceName: key.serviceName,
          serviceVersion: 1,
          commandName: 'createReservation',
          contractVersion: 1,
          origin: 'direct',
          payload: JSON.stringify({
            reservationId: 'rsv_later',
            expiresAt: 60_000,
          }),
        },
      });
      expect(later.result).toMatchObject({
        success: { serviceIndex: watermark + 1 },
      });
      await env.PINNED_PROVIDER.delete(holdOriginals);
      expect(
        (await source.executeCommandsThrough(watermark + 1)).result._tag,
      ).toBe('Success');
      const originalHistory = await history(1);
      const originalRepo = await Effect.runPromise(
        getServiceVersionRepo({ key: { ...key, serviceVersion: 1 } }),
      );
      expect(
        (await originalRepo.readPage(null, watermark + 1)).result._tag,
      ).toBe('Success');
      expect(
        (
          await originalHistory.getEvaluatedCommand({
            serviceIndex: watermark + 1,
          })
        ).result,
      ).toMatchObject({ success: { serviceIndex: watermark + 1 } });
      // V1 can acknowledge published history while the V2 fanout is held.
      expect(await rows('finalizedPosition')).toMatchObject([
        { lastIndex: watermark + 1, compactedThroughIndex: 0 },
      ]);
      await expect
        .poll(async () => {
          await deliverChainWork();
          return rows('finalizedPosition');
        })
        .toMatchObject([
          { lastIndex: watermark + 1, compactedThroughIndex: watermark },
        ]);
      expect((await rows('commands')).map(row => row.serviceIndex)).toEqual([
        watermark + 1,
      ]);
      await evictDurableObject(source);
      const rebuilt = await history(2);
      await env.PINNED_PROVIDER.put(holdPublication, '');
      await expect(commit()).rejects.toThrow(
        /service-version-archive-transport-failed/,
      );
      const through = { serviceIndex: watermark };
      const pendingEvaluation = (
        await rebuiltRepo.readEvaluatedCommand(through)
      ).result;
      expect(pendingEvaluation).toMatchObject({
        success: { serviceIndex: watermark },
      });
      expect(
        (await rebuilt.getEvaluatedCommand({ serviceIndex: watermark })).result,
      ).toEqual({ _tag: 'Success', success: null });
      expect(await deploy({ action: 'read' })).toMatchObject({
        servingOrder: 1,
      });
      expect(await rows('finalizedPosition')).toMatchObject([
        { lastIndex: watermark + 1, compactedThroughIndex: watermark },
      ]);
      await env.PINNED_PROVIDER.delete(holdPublication);
      await evictDurableObject(rebuiltRepo);
      expect(await commit()).toMatchObject({
        outcome: 'activated',
        servingOrder: 2,
      });
      expect(await rows('replaySubscribers')).toContainEqual(
        expect.objectContaining({
          serviceVersion: 2,
          initializationThroughIndex: watermark,
        }),
      );

      expect(
        (await rebuilt.getEvaluatedCommand({ serviceIndex: watermark + 1 }))
          .result,
      ).toEqual({ _tag: 'Success', success: null });
      expect((await rebuilt.getEvaluatedCommand(through)).result).toEqual(
        pendingEvaluation,
      );
      await evictDurableObject(rebuiltRepo);
      const v2Client = getNativeSystemApi(key.systemId);
      expect(
        await Effect.runPromise(
          v2Client.executeServiceQuery({
            serviceName: key.serviceName,
            serviceVersion: 2,
            query: selection,
          }),
        ),
      ).toEqual([{ id: 'rsv_initial', expiresAt: 60_000 }]);
      const original = await Effect.runPromise(
        readRpcEnvelope(await originalHistory.getEvaluatedCommand(prefix)),
      );
      const replay = await Effect.runPromise(
        readRpcEnvelope(await rebuilt.getEvaluatedCommand(prefix)),
      );
      expect(original).toMatchObject({
        outcome: { _tag: 'Success', success: null },
        operations: [{ resourceId: 'rsv_expired', operationName: 'create' }],
      });
      expect(replay).toMatchObject({
        outcome: {
          _tag: 'Failure',
          finalizedAt: original?.outcome.finalizedAt,
        },
        operations: [],
        id: original?.id,
      });
      expect(replay?.dispositionChainHash).not.toEqual(
        original?.dispositionChainHash,
      );
      expect((await source.executeCommand(prefix)).result).toEqual({
        _tag: 'Success',
        success: original,
      });
      if (original === null) expect.fail('Missing original evaluation');
      const {
        operations: _operations,
        dispositionChainHash: _hash,
        ...admitted
      } = original;
      expect((await source.getServiceCommand(prefix)).result).toEqual({
        _tag: 'Success',
        success: admitted,
      });
      // Explicit cold startup still catches up ordinary finalized tail.
      expect((await rebuiltRepo.awaitStartup()).result._tag).toBe('Success');
      expect(
        (
          await rebuiltRepo.readEvaluatedCommand({
            serviceIndex: watermark + 1,
          })
        ).result,
      ).toMatchObject({ success: { serviceIndex: watermark + 1 } });
      expect((await rows('commands')).map(row => row.serviceIndex)).toContain(
        watermark + 1,
      );
      await env.PINNED_PROVIDER.delete(holdTail);
      expect(
        await Effect.runPromise(
          v1Client.executeServiceQuery({
            serviceName: key.serviceName,
            serviceVersion: 1,
            query: selection,
          }),
        ),
      ).toEqual([
        { id: 'rsv_expired', expiresAt: -1 },
        { id: 'rsv_initial', expiresAt: 60_000 },
        { id: 'rsv_later', expiresAt: 60_000 },
      ]);
      expect(
        await Effect.runPromise(
          v1Client.executeServiceCommand(reservationsV1, {
            contractName: 'createReservation',
            payload: { reservationId: 'rsv_v1_write', expiresAt: 70_000 },
          }),
        ),
      ).toMatchObject({ _tag: 'Success', success: null });
      expect(
        await Effect.runPromise(
          v2Client.executeServiceCommand(reservationsV2, {
            contractName: 'createReservation',
            payload: { reservationId: 'rsv_v2_write', expiresAt: 80_000 },
          }),
        ),
      ).toMatchObject({ _tag: 'Success', success: null });
    },
  ));

it('rejects a change to a retained Service predecessor strategy without writes', () =>
  withV1(async ({ source, beginSuccessor, preflight, catalogRows, rows }) => {
    const commit = await beginSuccessor();
    expect(await commit()).toMatchObject({
      outcome: 'activated',
      servingOrder: 2,
    });
    const v1Client = getNativeSystemApi(key.systemId);
    expect(
      await Effect.runPromise(
        v1Client.executeServiceCommand(reservationsV1, {
          contractName: 'createReservation',
          payload: { reservationId: 'rsv_incumbent', expiresAt: 60_000 },
        }),
      ),
    ).toMatchObject({ _tag: 'Success', success: null });
    const position = { serviceIndex: 1 };
    const original = (await source.executeCommand(position)).result;
    expect(original).toMatchObject({ success: { serviceIndex: 1 } });

    const branch = upgradeService({
      version: 2,
      branchFrom: reservationsV1,
      contracts: { createReservation: createReservationV2 },
    });
    const candidate = makeSystemSpec({
      system: makeSystem({
        ...system,
        services: {
          reservations: { releases: { 1: reservationsV1, 2: branch } },
        },
      }),
    });
    const incumbent = await Effect.runPromise(
      getServiceVersionRepo({ key: { ...key, serviceVersion: 1 } }),
    );
    expect((await incumbent.readPage(null, 1)).result).toMatchObject({
      success: { checkpoint: { caughtUpThrough: 1 } },
    });
    const subscribers = await rows('replaySubscribers');
    const before = catalogRows();
    expect((await preflight(candidate)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
    expect(catalogRows()).toEqual(before);
    expect(await rows('replaySubscribers')).toEqual(subscribers);
    expect((await source.executeCommand(position)).result).toEqual(original);
  }));
