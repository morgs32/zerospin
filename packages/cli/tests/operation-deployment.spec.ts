import { randomUUID } from 'node:crypto';
import { mkdir, mkdtempDisposable, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { makeSystemApi } from '@zerospin/sdk/server';
import { aggregateChainNameUtils } from '@zerospin/system-worker/AggregateChain/aggregateChainName';
import { serviceChainNameUtils } from '@zerospin/system-worker/ServiceChain/serviceChainName';
import { serviceVersionRepoNameUtils } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoName';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { accountV1 } from '../../system-worker/tests/declarations/aggregates/accountV1.ts';
import { reservationsV1 } from '../../system-worker/tests/service-external-delivery/reservationsV1.ts';
import { reservationsV2 } from '../../system-worker/tests/service-external-delivery/reservationsV2.ts';
import { usersV1 } from '../../system-worker/tests/service-external-delivery/usersV1.ts';
import { usersV2 } from '../../system-worker/tests/service-external-delivery/usersV2.ts';

import {
  secretKey,
  stageDeployments,
  startInstance,
} from './fixtures/operation-deployment/hostedFixture.ts';

const deadline = { timeout: 15_000, interval: 50 };
const release1 = { serviceName: 'reservations', serviceVersion: 1 };
const release2 = { serviceName: 'reservations', serviceVersion: 2 };
const stable = 'operation-instance';

it('serves the next hosted deployment while the original external operation is outstanding', async () => {
  await using workspace = await mkdtempDisposable(
    join(tmpdir(), 'zerospin-operation-deployment-'),
  );
  await symlink(
    fileURLToPath(new URL('../../../node_modules', import.meta.url)),
    join(workspace.path, 'node_modules'),
  );
  await using cleanup = new globalThis.AsyncDisposableStack();
  const { first, next, confirm } = await stageDeployments(
    cleanup,
    workspace.path,
  );
  const { active, activate, origin, ownerBindings, systemId } =
    await startInstance(cleanup, workspace.path, stable, first, next);
  const otherDirectory = join(workspace.path, 'other-instance');
  await mkdir(otherDirectory);
  const otherName = 'isolated-operation-instance';
  const other = await startInstance(
    cleanup,
    otherDirectory,
    otherName,
    first,
    first,
  );
  expect(other.systemId).not.toBe(systemId);
  await other.activate({ ...first, attemptId: randomUUID() }, 0);

  // Both CLI submissions are staged so Workerd can keep one in-flight RPC
  // alive. Service readiness comes from the Instance's real catalog commit.
  const initial = await activate(first, 0);
  await confirm(initial, 0);
  const deployment1 = initial.deploymentId;
  const api = makeSystemApi({ url: origin, secretKey });
  const original = api.getServiceApi(reservationsV1);
  const successor = api.getServiceApi(reservationsV2);
  const users = api.getServiceApi(usersV1);
  const reservationId = 'rsv_deploy_pending';
  const userId = 'usr_pending';
  const otherApi = makeSystemApi({ url: other.origin, secretKey });
  const otherReservations = otherApi.getServiceApi(reservationsV1);
  expect(
    await Effect.runPromise(
      otherReservations.createReservation({
        reservationId,
        expiresAt: 71,
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(
      otherApi.getServiceApi(usersV1).createUser({
        userId,
        aggregateId: reservationId,
        username: 'rowan',
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });

  const aggregateId = 'account_unrelated';
  const unrelated = api.getAggregateApi(accountV1, aggregateId);
  expect(await Effect.runPromise(unrelated.receiveCommand({}))).toMatchObject({
    _tag: 'Success',
  });
  const aggregateChain = (
    await active.getDurableObjectNamespace('AGGREGATE_CHAIN', stable)
  ).getByName(
    Effect.runSync(
      aggregateChainNameUtils.makeName({
        systemId,
        aggregateId,
        aggregateName: 'account',
      }),
    ),
  );
  const aggregateBefore = (
    await aggregateChain.getAggregateCommand({ aggregateIndex: 1 })
  ).result;
  expect(aggregateBefore).toMatchObject({
    success: { commandName: 'receiveCommand', outcome: { _tag: 'Success' } },
  });
  expect(
    await Effect.runPromise(
      users.createUser({
        userId,
        aggregateId: reservationId,
        username: 'juniper',
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  const bucket = await active.getR2Bucket('PINNED_PROVIDER', stable);
  await bucket.put('control/' + reservationId, 'held');
  const work = Effect.runPromise(
    original.requestReservationUsername({ reservationId, userId }),
  );
  void work.catch(() => {});
  const effectKey = 'reservation/' + reservationId;
  const effectBefore = await vi.waitFor(async () => {
    const effect = await bucket.head(effectKey);
    expect(effect).toMatchObject({
      customMetadata: {
        attempt: expect.stringMatching(/^provider\/rsv_deploy_pending\/1\//),
      },
    });
    return effect;
  }, deadline);

  const oldName = getOwnerReleaseBindingName(release1);
  const namespace = await active.getDurableObjectNamespace(
    'SERVICE_VERSION_REPO',
    ownerBindings[oldName],
  );
  const repoName = Effect.runSync(
    serviceVersionRepoNameUtils.makeName({ systemId, ...release1 }),
  );
  const repo = namespace.getByName(repoName);
  const chain = (
    await active.getDurableObjectNamespace('SERVICE_CHAIN', stable)
  ).getByName(
    Effect.runSync(
      serviceChainNameUtils.makeName({
        systemId,
        serviceName: release1.serviceName,
      }),
    ),
  );
  const parent = (await chain.getServiceCommand({ serviceIndex: 1 })).result
    .success;
  expect(parent).toMatchObject({
    ...release1,
    origin: 'direct',
    outcome: { _tag: 'Success' },
  });
  expect((await repo.inspectPendingInvocations()).result).toMatchObject({
    success: [
      { parentCommandId: parent.id, operationIndex: 0, step: 'running' },
    ],
  });

  const position = { parentCommandId: parent.id, operationIndex: 0 };
  const catalog = (
    await active.getDurableObjectNamespace('SYSTEM_REPO', stable)
  ).getByName('system');
  expect((await catalog.reconcileReleaseUse(release1)).result).toMatchObject({
    success: [
      expect.objectContaining({
        release: release1,
        work: expect.arrayContaining([
          expect.objectContaining({ ...position, step: 'running' }),
        ]),
      }),
    ],
  });

  const updated = await activate(next, 1);
  await confirm(updated, 1);
  const deployment2 = updated.deploymentId;
  expect(deployment2).not.toBe(deployment1);
  expect(
    await Effect.runPromise(
      api.getServiceApi(usersV2).queries.findUsername({
        aggregateId: reservationId,
        userId,
      }),
    ),
  ).toEqual({ _tag: 'Success', success: 'v2:juniper' });
  expect(
    (await chain.getServiceCommand({ serviceIndex: 2 })).result.success,
  ).toBeNull();
  const reads = async () => {
    const { objects } = await bucket.list({ prefix: 'username-read/' });
    return Promise.all(
      objects.map(async ({ key }: { key: string }) =>
        (await bucket.get(key))?.json(),
      ),
    );
  };
  const lookup = { aggregateId: reservationId, userId };
  expect(await reads()).toEqual([{ serviceVersion: 2, input: lookup }]);
  expect(await bucket.head('release/' + reservationId)).toBeNull();
  const continuationControl = `continuation-control/${position.parentCommandId}/${position.operationIndex}`;
  await bucket.put(continuationControl, 'lose');
  await bucket.put('release/' + reservationId, '');

  const attempts = async () => {
    const { objects } = await bucket.list({ prefix: 'continuation/' });
    return Promise.all(
      objects.map(async (item: { key: string }) =>
        (await bucket.get(item.key))?.json(),
      ),
    );
  };
  const lost = await vi.waitFor(async () => {
    const calls = await attempts();
    expect(calls).toContainEqual(
      expect.objectContaining({
        lost: true,
        input: expect.objectContaining({
          parentCommandId: parent.id,
          operationIndex: 0,
        }),
        result: { _tag: 'Success', success: { serviceIndex: 2 } },
      }),
    );
    return calls.find(call => call.lost);
  }, deadline);
  const beforeRestart = await vi.waitFor(async () => {
    const committed = (await chain.getServiceCommand({ serviceIndex: 2 }))
      .result.success;
    expect(committed).toMatchObject({
      ...release1,
      sourceIndex: 1,
      operationIndex: 0,
      outcome: { _tag: 'Success' },
    });
    return committed;
  }, deadline);
  expect((await repo.inspectInvocation(position)).result).toMatchObject({
    success: { invocation: { status: 'submitting', submission: lost.input } },
  });
  const activation = await repo.activation();
  await expect(repo.restart()).rejects.toThrow();
  await bucket.put(continuationControl, 'acknowledge');
  const recovered = namespace.getByName(repoName);
  expect(await recovered.activation()).not.toBe(activation);
  await recovered.runRecovery();
  await expect
    .poll(attempts, deadline)
    .toContainEqual({ ...lost, lost: false });
  const deliveries = await attempts();
  expect(deliveries.filter(delivery => !delivery.lost)).toHaveLength(1);
  expect(deliveries.map(({ lost: _lost, ...delivery }) => delivery)).toEqual(
    deliveries.map(() => ({ input: lost.input, result: lost.result })),
  );
  await expect
    .poll(
      async () => (await recovered.inspectPendingInvocations()).result,
      deadline,
    )
    .toEqual({
      _tag: 'Success',
      success: [],
    });
  expect(await work).toEqual(parent.outcome);

  const child = (await chain.getServiceCommand({ serviceIndex: 2 })).result
    .success;
  expect(child).toMatchObject({
    ...release1,
    origin: 'continuation',
    sourceIndex: 1,
    operationIndex: 0,
    commandName: 'completeReservationProbe',
    outcome: { _tag: 'Success' },
  });
  expect(child).not.toHaveProperty('parentCommandId');
  expect(child).toEqual(beforeRestart);
  expect(JSON.parse(child.payload).outcome).toMatchObject({
    _tag: 'Success',
    success: 'juniper',
  });
  expect(
    await Effect.runPromise(
      original.queries.readReservation({ id: reservationId }),
    ),
  ).toMatchObject({
    _tag: 'Success',
    success: { id: reservationId, expiresAt: 1 },
  });
  expect(await reads()).toEqual(
    expect.arrayContaining([
      { serviceVersion: 1, input: lookup },
      { serviceVersion: 2, input: lookup },
    ]),
  );
  expect(await reads()).toHaveLength(2);

  const newName = getOwnerReleaseBindingName(release2);
  const newRepo = (
    await active.getDurableObjectNamespace(
      'SERVICE_VERSION_REPO',
      ownerBindings[newName],
    )
  ).getByName(
    Effect.runSync(
      serviceVersionRepoNameUtils.makeName({ systemId, ...release2 }),
    ),
  );
  expect(
    (await newRepo.readEvaluatedCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    success: {
      id: child.id,
      sourceIndex: 1,
      operationIndex: 0,
      payload: child.payload,
      outcome: { _tag: 'Success' },
      operations: [{ operationName: 'create', resourceId: reservationId }],
    },
  });
  expect(
    await Effect.runPromise(
      successor.queries.readReservation({ id: reservationId }),
    ),
  ).toMatchObject({
    _tag: 'Success',
    success: { id: reservationId, expiresAt: 1 },
  });
  expect(
    (await chain.getServiceCommand({ serviceIndex: 3 })).result.success,
  ).toBeNull();
  const providerAttempts = await bucket.list({
    prefix: 'provider/' + reservationId + '/',
  });
  expect(
    providerAttempts.objects.map(({ key }: { key: string }) => key),
  ).toEqual([(await bucket.head(effectKey))?.customMetadata?.attempt]);
  expect((await bucket.list({ prefix: effectKey })).objects).toHaveLength(1);
  expect(await bucket.head(effectKey)).toMatchObject({
    etag: effectBefore.etag,
    customMetadata: effectBefore.customMetadata,
  });

  expect(
    await Effect.runPromise(
      otherReservations.queries.readReservation({ id: reservationId }),
    ),
  ).toMatchObject({
    _tag: 'Success',
    success: { id: reservationId, expiresAt: 71 },
  });
  const otherBucket = await other.active.getR2Bucket(
    'PINNED_PROVIDER',
    otherName,
  );
  expect((await otherBucket.list()).objects).toEqual([]);
  expect(
    (await aggregateChain.getAggregateCommand({ aggregateIndex: 1 })).result,
  ).toEqual(aggregateBefore);
  expect(
    (await aggregateChain.getAggregateCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  const freshId = 'rsv_deploy_fresh';
  expect(
    await Effect.runPromise(
      successor.performReservationWork({
        reservationId: freshId,
        mode: 'noop',
        expiresAt: 1,
      }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(successor.queries.readReservation({ id: freshId })),
  ).toMatchObject({
    _tag: 'Success',
    success: { id: freshId, expiresAt: 200 },
  });
  expect(
    (await bucket.list({ prefix: 'provider/' + freshId + '/' })).objects.map(
      ({ key }: { key: string }) => key,
    ),
  ).toEqual([expect.stringMatching(/^provider\/rsv_deploy_fresh\/2\//)]);
  console.info({
    deployment1,
    deployment2,
    sourceCommandId: parent.id,
    operationIndex: 0,
    childCommandId: child.id,
    fixtureEffectKey: effectKey,
    emittingRelease: release1,
    addressedRelease: { serviceName: 'users', serviceVersion: 1 },
    continuationDeliveryAttempts: deliveries.length,
    providerEffects: 1,
  });
}, 150_000);
