import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData, ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { encodeError, makeZerospinError } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getServiceVersionChain } from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import type { IEvaluatedServiceCommand } from '@zerospin/system-worker/ServiceVersionChain/evaluatedServiceCommand';
import { getServiceVersionRepo } from '@zerospin/system-worker/ServiceVersionRepo/getServiceVersionRepo';
import { serviceVersionRepoNameUtils } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoName';
import type { SystemRepo } from '@zerospin/system-worker/SystemRepo/SystemRepo';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, it, vi } from 'vitest';

import { bookingClerkV1 } from '../../../../packages/system-worker/tests/service-replay/bookingClerkV1.ts';

import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      SERVICE_RECONSTRUCTED_REPO: Env['SERVICE_VERSION_REPO'];
      SERVICE_REPLAY_LIFECYCLE_CATALOG: DurableObjectNamespace<
        Rpc.DurableObjectBranded & {
          selectLifecycleSystem(
            spec: ISystemSpec,
          ): ReturnType<SystemRepo['registerSystemSpec']>;
        }
      >;
    }
  }
}

async function read<A, E>(reply: Promise<IRpcEnvelope<A, E>>) {
  return Effect.runPromise(readRpcEnvelope(await reply));
}

afterEach(() => vi.restoreAllMocks());

it('preserves one ordinary Service Actor command across original recovery and release history', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  await read(
    catalog.registerSystemSpec({
      spec: makeSystemSpec({ system: pinnedOlderConfig().system }),
    }),
  );
  await read(catalog.initialize());
  const key = { systemId: getInstanceSystemId(), serviceName: 'reservations' };
  const v1 = { ...key, serviceVersion: 1 };
  const source = Effect.runSync(getServiceChain({ key }));
  const repoName = Effect.runSync(serviceVersionRepoNameUtils.makeName(v1));
  const addressed = env.SERVICE_VERSION_REPO.getByName(repoName);
  const published = Effect.runSync(getServiceVersionChain({ key: v1 }));
  const parallel = await Effect.runPromise(
    getServiceVersionChain({ key: { ...key, serviceVersion: 2 } }),
  );
  const guard = vi.spyOn(bookingClerkV1.guards, 'bookClerkReservation');
  const authorize = vi.spyOn(bookingClerkV1, 'authorize');
  const reservationId = 'rsv_legacy';
  const claims = { identity: { reservationId }, claims: {} };
  const payload = JSON.stringify({ reservationId, holdMillis: 7 });

  // Drop the addressed Repo's execution reply after committing this command.
  const discardedReplies: IEvaluatedServiceCommand[] = [];
  const deliver = ServiceVersionRepo.prototype.deliverCommands;
  const lostReply = vi
    .spyOn(ServiceVersionRepo.prototype, 'deliverCommands')
    .mockImplementation(async function (this: ServiceVersionRepo, commands) {
      const reply = await deliver.call(this, commands);
      const evaluated =
        reply.result._tag === 'Success' ? reply.result.success[0] : undefined;
      if (this.key.serviceVersion === 1 && evaluated?.payload === payload) {
        discardedReplies.push(evaluated);
        const failure = await Effect.runPromise(
          encodeError(makeZerospinError('outbox-delivery-unavailable')),
        );
        return { ...reply, result: { _tag: 'Failure', failure } };
      }
      return reply;
    });
  const admitted = await read(
    source.admitDirectCommand({
      command: {
        kind: 'actor',
        origin: 'direct',
        actorName: 'bookingClerk',
        actorVersion: 1,
        claims,
        commandName: 'bookClerkReservation',
        contractVersion: 1,
        serviceName: key.serviceName,
        serviceVersion: 1,
        payload,
      },
    }),
  );
  const position = { serviceIndex: admitted.serviceIndex };
  expect((await source.executeCommand(position)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'outbox-delivery-unavailable' },
  });
  const [original] = discardedReplies;
  if (!original) expect.fail('Expected a committed original execution reply');
  if (original.kind !== 'actor') expect.fail('Expected an Actor command');
  expect(original.claims).toEqual(claims);
  expect(original.actorAccess).toEqual({
    _tag: 'Authorized',
    access: { desk: null },
  });
  expect(original).toMatchObject({
    ...position,
    id: admitted.id,
    origin: 'direct',
    actorName: 'bookingClerk',
    actorVersion: 1,
    serviceVersion: 1,
    payload,
    operations: [{ operationName: 'create', modelName: 'reservation' }],
    outcome: { _tag: 'Success', success: null, finalizedAt: expect.any(Date) },
  });
  expect(await read(source.getServiceCommand(position))).toMatchObject({
    id: admitted.id,
    ...position,
    outcome: null,
  });
  const originalPage = await read(addressed.readPage(null));
  expect(originalPage).toMatchObject({
    rows: [{ modelName: 'reservation', resourceId: reservationId }],
    checkpoint: {
      caughtUpThrough: position.serviceIndex,
      dispositionChainHash: original.dispositionChainHash,
    },
  });
  expect(guard).toHaveBeenCalledTimes(1);
  const authorizationCount = authorize.mock.calls.length;
  expect(authorizationCount).toBe(2);

  lostReply.mockRestore();
  await evictDurableObject(addressed);
  await expect
    .poll(() => source.executeCommand(position), { timeout: 5_000 })
    .toMatchObject({
      result: { _tag: 'Success', success: original },
    });
  expect(await read(addressed.readEvaluatedCommand(position))).toEqual(
    original,
  );
  await expect
    .poll(() => read(published.getEvaluatedCommand(position)))
    .toEqual(original);

  // The already enrolled V2 publishes its own guard refusal through live replay.
  const {
    operations: _operations,
    dispositionChainHash,
    ...originalInput
  } = original;
  const receiving = {
    ...originalInput,
    operations: [],
    outcome: {
      _tag: 'Failure',
      failure: expect.objectContaining({ code: 'actor-guard-failed' }),
      finalizedAt: original.outcome.finalizedAt,
    },
  };
  await expect
    .poll(() => read(parallel.getEvaluatedCommand(position)), {
      timeout: 5_000,
    })
    .toMatchObject(receiving);
  const liveEvaluation = await read(parallel.getEvaluatedCommand(position));
  expect(liveEvaluation).toEqual({
    ...receiving,
    dispositionChainHash: expect.any(String),
  });
  expect(liveEvaluation?.dispositionChainHash).not.toBe(dispositionChainHash);

  // Enroll the new releases after finalization so V3 rebuilds and V4 imports.
  await read(
    env.SERVICE_REPLAY_LIFECYCLE_CATALOG.getByName(
      'system',
    ).selectLifecycleSystem(makeSystemSpec({ system })),
  );
  await read(
    source.enrollServiceReleases({
      attemptId: crypto.randomUUID(),
      catalogOrder: 1,
      acceptanceOrder: 1,
      releases: [
        { version: 1 },
        { version: 2, rebuildFrom: 1 },
        { version: 3, rebuildFrom: 2 },
        { version: 4, branchFrom: 1 },
      ],
    }),
  );
  const subscriberReply: IRpcEnvelope<IRepoTableData> =
    await source.getRepoTableRows({ tableName: 'replaySubscribers' });
  const subscribers = await Effect.runPromise(readRpcEnvelope(subscriberReply));
  expect(subscribers.rows).toContainEqual(
    expect.objectContaining({
      serviceVersion: 3,
      initializationThroughIndex: position.serviceIndex,
    }),
  );
  const rebuilt = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...key, serviceVersion: 3 } }),
  );
  await read(rebuilt.awaitStartup());
  expect(await read(rebuilt.readEvaluatedCommand(position))).toEqual({
    ...receiving,
    dispositionChainHash: expect.any(String),
    outcome: {
      ...receiving.outcome,
      failure: expect.objectContaining({
        code: 'service-contract-unsupported',
      }),
    },
  });
  expect(await read(rebuilt.readPage(null))).toMatchObject({ rows: [] });
  const branch = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...key, serviceVersion: 4 } }),
  );
  await read(branch.awaitStartup());
  expect(await read(branch.readPage(null))).toEqual(originalPage);
  expect(await read(branch.readEvaluatedCommand(position))).toEqual(original);

  const restored = env.SERVICE_RECONSTRUCTED_REPO.getByName(repoName);
  await read(restored.awaitStartup());
  expect(await read(restored.readPage(null))).toEqual(originalPage);
  expect(await read(restored.readEvaluatedCommand(position))).toEqual(original);
  expect(await read(source.executeCommand(position))).toEqual(original);
  expect(await read(published.getEvaluatedCommand(position))).toEqual(original);
  expect(guard).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledTimes(authorizationCount);
}, 20_000);
