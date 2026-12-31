import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import {
  getAggregateVersionChain,
  getServiceVersionChain,
} from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { ServiceActorVersionRepo } from '@zerospin/system-worker/ServiceActorVersionRepo/ServiceActorVersionRepo';
import { getServiceChain } from '@zerospin/system-worker/ServiceChain/getServiceChain';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { beforeEach, expect, vi } from 'vitest';

import { testIn } from '../../../../packages/system-worker/tests/workerdProject.ts';

import { cartObserverV1 } from './cartObserverV1.ts';
import { catalogObserverV1 } from './catalogObserverV1.ts';
import { marketplaceV1 } from './marketplaceV1.ts';
import { system } from './system.ts';
import { userV1 } from './userV1.ts';

const systemId = getInstanceSystemId();
const owner = {
  systemId,
  serviceName: marketplaceV1.name,
  serviceVersion: marketplaceV1.version,
};
const tableName = 'actorVersionRepoFanoutSubscribers';
const serviceSubscriber = {
  actorName: catalogObserverV1.name,
  identityKey: JSON.stringify(catalogObserverV1.ownerWide.identity),
};

beforeEach(async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  await Effect.runPromise(
    readRpcEnvelope(
      await catalog.registerSystemSpec({ spec: makeSystemSpec({ system }) }),
    ),
  );
});

testIn('shopping-owner-wide-activation')(
  'starts owner-wide Actors before login and keeps one ordered feed per Shopping owner',
  async () => {
    const api = getNativeSystemApi(systemId);
    await Effect.runPromise(api.initialize());
    const service = await Effect.runPromise(
      getServiceVersionChain({ key: owner }),
    );
    await expect
      .poll(() => service.getRepoTableRows({ tableName }), { timeout: 8000 })
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            rows: [{ ...serviceSubscriber, acknowledgedServiceIndex: 0 }],
          },
        },
      });

    const cartSubscriber = {
      actorName: cartObserverV1.name,
      identityKey: JSON.stringify(cartObserverV1.ownerWide.identity),
    };
    for (const [aggregateId, through] of [
      ['user_alpha', 3],
      ['user_beta', 2],
    ] as const) {
      for (let index = 1; index <= through; index++) {
        const outcome = await Effect.runPromise(
          api.executeSystemAggregateCommand(userV1, {
            aggregateId,
            contractName: 'addReleaseCartItem',
            payload: {
              cartId: 'crt_observed',
              cartItemId: 'cit_observed',
              product: { id: 'prd_observed', name: 'Observed', price: 100 },
            },
          }),
        );
        expect(outcome._tag).toBe('Success');
        if (index === 1 || index === through) {
          const history = await Effect.runPromise(
            getAggregateVersionChain({
              key: {
                systemId,
                aggregateName: userV1.name,
                aggregateVersion: userV1.version,
                aggregateId,
              },
            }),
          );
          await expect
            .poll(() => history.getRepoTableRows({ tableName }), {
              timeout: 8000,
            })
            .toMatchObject({
              result: {
                _tag: 'Success',
                success: {
                  rows: [
                    { ...cartSubscriber, acknowledgedAggregateIndex: index },
                  ],
                },
              },
            });
        }
      }
    }

    const source = Effect.runSync(
      getServiceChain({ key: { systemId, serviceName: owner.serviceName } }),
    );
    for (let index = 1; index <= 2; index++) {
      const { result } = await source.executeDirectCommand({
        command: {
          serviceName: owner.serviceName,
          serviceVersion: owner.serviceVersion,
          kind: 'system',
          origin: 'system',
          commandName: 'createProduct',
          contractVersion: 1,
          payload: JSON.stringify({
            id: 'prd_observed_' + index,
            name: 'Observed',
            description: 'Fixture product',
            price: 100,
          }),
        },
      });
      expect(result).toMatchObject({
        _tag: 'Success',
        success: { _tag: 'Success' },
      });
    }
    await expect
      .poll(() => service.getRepoTableRows({ tableName }), { timeout: 8000 })
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            rows: [{ ...serviceSubscriber, acknowledgedServiceIndex: 2 }],
          },
        },
      });
  },
  30000,
);

testIn('shopping-owner-wide-activation-service')(
  'retries a lost owner-wide activation acknowledgement without duplicating the feed',
  async () => {
    const start = ServiceActorVersionRepo.prototype.startOwnerWideActivation;
    let dropped = false;
    using starts = vi
      .spyOn(ServiceActorVersionRepo.prototype, 'startOwnerWideActivation')
      .mockImplementation(async function (this: ServiceActorVersionRepo) {
        const reply = await start.call(this);
        if (!dropped && reply.result._tag === 'Success') {
          dropped = true;
          throw new Error(
            'Fixture lost the owner-wide activation acknowledgement',
          );
        }
        return reply;
      });
    const repo = Effect.runSync(ServiceVersionRepo.getRepo({ key: owner }));
    await repo.awaitStartup();
    await expect
      .poll(() => starts.mock.calls.length, { timeout: 8000 })
      .toBe(2);
    expect(dropped).toBe(true);
    const marker =
      'owner-wide-actor:catalogObserver@1:' + serviceSubscriber.identityKey;
    await expect
      .poll(() =>
        runInDurableObject(repo, (_instance, state) =>
          state.storage.kv.get(marker),
        ),
      )
      .toBe(true);
    await evictDurableObject(repo);
    await repo.awaitStartup();
    await runDurableObjectAlarm(repo);
    expect(starts).toHaveBeenCalledTimes(2);
    const chain = await Effect.runPromise(
      getServiceVersionChain({ key: owner }),
    );
    await expect
      .poll(() => chain.getRepoTableRows({ tableName }), { timeout: 8000 })
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            rows: [{ ...serviceSubscriber, acknowledgedServiceIndex: 0 }],
          },
        },
      });
  },
  20000,
);
