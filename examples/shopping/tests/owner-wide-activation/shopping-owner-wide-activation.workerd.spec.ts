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
import * as Schema from 'effect/Schema';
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
          origin: 'direct',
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

testIn('shopping-owner-wide-activation-service')(
  'recovers an ordered Service membership grant and withdrawal under the full identity',
  async () => {
    const source = Effect.runSync(
      getServiceChain({ key: { systemId, serviceName: owner.serviceName } }),
    );
    const chain = await Effect.runPromise(
      getServiceVersionChain({ key: owner }),
    );
    const userId = 'same-account';
    const actorKey = { ...owner, actorName: 'catalogMember', actorVersion: 1 };
    const east = Effect.runSync(
      ServiceActorVersionRepo.getRepo({
        key: { ...actorKey, identity: { userId, region: 'east' } },
      }),
    );
    const west = Effect.runSync(
      ServiceActorVersionRepo.getRepo({
        key: { ...actorKey, identity: { userId, region: 'west' } },
      }),
    );
    const subscriber = (region: string, acknowledgedServiceIndex: number) => ({
      actorName: 'catalogMember',
      identityKey: JSON.stringify({ region, userId }),
      acknowledgedServiceIndex,
    });
    const decodeSubscribers = Schema.decodeUnknownSync(
      Schema.Array(
        Schema.Struct({
          actorName: Schema.String,
          identityKey: Schema.String,
          acknowledgedServiceIndex: Schema.Number,
        }),
      ),
    );
    const subscribers = async () => {
      const response = await chain.getRepoTableRows({ tableName });
      const { rows } = await Effect.runPromise(readRpcEnvelope(response));
      return decodeSubscribers(rows).filter(
        row => row.actorName === 'catalogMember',
      );
    };
    const transitionCalls: [boolean, number][] = [];
    const releaseWestGrant = Promise.withResolvers<void>();
    const releaseWestWithdrawal = Promise.withResolvers<void>();
    let eastWithdrawalApplied = false;
    const setDemand = ServiceActorVersionRepo.prototype.setMembershipDemand;
    using _demand = vi
      .spyOn(ServiceActorVersionRepo.prototype, 'setMembershipDemand')
      .mockImplementation(
        async function (this: ServiceActorVersionRepo, wanted, through) {
          if (through === 2 || through === 3) {
            transitionCalls.push([wanted, through]);
            if (through === 2 && transitionCalls.length === 1) {
              await releaseWestGrant.promise;
              await setDemand.call(this, wanted, through);
              throw new Error(
                'Fixture lost the Service membership acknowledgement',
              );
            }
          }
          if (through === 3) await releaseWestWithdrawal.promise;
          const reply = await setDemand.call(this, wanted, through);
          if (through === 4 && !wanted && reply.result._tag === 'Success') {
            eastWithdrawalApplied = true;
          }
          return reply;
        },
      );

    try {
      for (const [region, active] of [
        ['east', true],
        ['west', true],
        ['west', false],
      ] as const) {
        const response = await source.executeDirectCommand({
          command: {
            serviceName: owner.serviceName,
            serviceVersion: owner.serviceVersion,
            origin: 'direct',
            commandName: 'setCatalogMembership',
            contractVersion: 1,
            payload: JSON.stringify({
              resourceId: 'cme_' + region,
              userId,
              region,
              active,
            }),
          },
        });
        expect(response.result).toMatchObject({
          _tag: 'Success',
          success: { _tag: 'Success' },
        });
        if (region === 'west' && active) {
          await expect
            .poll(() => transitionCalls, { timeout: 8000 })
            .toEqual([[true, 2]]);
        }
      }
      releaseWestGrant.resolve();
      await expect
        .poll(() => transitionCalls, { timeout: 8000 })
        .toEqual([
          [true, 2],
          [true, 2],
          [false, 3],
        ]);
      await expect
        .poll(subscribers, { timeout: 8000 })
        .toEqual(
          expect.arrayContaining([
            subscriber('east', 3),
            subscriber('west', 3),
          ]),
        );
      expect(await subscribers()).toHaveLength(2);
    } finally {
      releaseWestGrant.resolve();
      releaseWestWithdrawal.resolve();
    }
    await expect
      .poll(
        () =>
          west.getRepoTableRows({
            tableName: 'materializationHead',
          }),
        { timeout: 8000 },
      )
      .toMatchObject({
        result: { _tag: 'Success', success: { rows: [{ serviceIndex: 3 }] } },
      });
    await expect
      .poll(subscribers, { timeout: 8000 })
      .toEqual([subscriber('east', 3)]);

    expect(
      (await east.setSessionDemand('catalog-connection', true)).result._tag,
    ).toBe('Success');
    expect(
      (
        await source.executeDirectCommand({
          command: {
            serviceName: owner.serviceName,
            serviceVersion: owner.serviceVersion,
            origin: 'direct',
            commandName: 'setCatalogMembership',
            contractVersion: 1,
            payload: JSON.stringify({
              resourceId: 'cme_east',
              userId,
              region: 'east',
              active: false,
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    await expect
      .poll(() => eastWithdrawalApplied, { timeout: 8000 })
      .toBe(true);
    await evictDurableObject(east);
    expect(
      (
        await source.executeDirectCommand({
          command: {
            serviceName: owner.serviceName,
            serviceVersion: owner.serviceVersion,
            origin: 'direct',
            commandName: 'createProduct',
            contractVersion: 1,
            payload: JSON.stringify({
              id: 'prd_active_connection',
              name: 'Active connection',
              description: 'Fixture product',
              price: 100,
            }),
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { _tag: 'Success' } });
    await expect
      .poll(subscribers, { timeout: 8000 })
      .toEqual([subscriber('east', 5)]);
    expect(
      (await east.setSessionDemand('catalog-connection', false)).result._tag,
    ).toBe('Success');
    await expect.poll(subscribers, { timeout: 8000 }).toEqual([]);
    expect(
      await east.getRepoTableRows({ tableName: 'materializationHead' }),
    ).toMatchObject({
      result: { _tag: 'Success', success: { rows: [{ serviceIndex: 5 }] } },
    });
  },
  40000,
);

testIn('shopping-owner-wide-activation-service')(
  'rolls back a membership transition with its owner model commit',
  async () => {
    const source = Effect.runSync(
      getServiceChain({ key: { systemId, serviceName: owner.serviceName } }),
    );
    const repo = Effect.runSync(ServiceVersionRepo.getRepo({ key: owner }));
    await repo.awaitStartup();
    let sawPendingTransition = false;
    const resourceId = 'cme_rollback';
    const prefix = 'actor-membership/';
    await runInDurableObject(repo, (_instance, { storage }) => {
      const exec = storage.sql.exec.bind(storage.sql);
      vi.spyOn(storage.sql, 'exec').mockImplementation((query, ...args) => {
        if (
          query.startsWith('insert into "materializationHead"') &&
          Array.from(storage.kv.list({ prefix: prefix + 'pending/' })).some(
            ([key]) => key.includes('rollback-account'),
          )
        ) {
          sawPendingTransition = true;
          throw new Error('Fixture rejected the materialization head write');
        }
        return exec(query, ...args);
      });
    });

    try {
      const response = await source.executeDirectCommand({
        command: {
          serviceName: owner.serviceName,
          serviceVersion: owner.serviceVersion,
          origin: 'direct',
          commandName: 'setCatalogMembership',
          contractVersion: 1,
          payload: JSON.stringify({
            resourceId,
            userId: 'rollback-account',
            region: 'east',
            active: true,
          }),
        },
      });
      expect(response.result._tag).toBe('Failure');
      expect(sawPendingTransition).toBe(true);
      expect(
        await runInDurableObject(repo, (_instance, { storage }) => ({
          transitions: Array.from(storage.kv.list({ prefix })).filter(([key]) =>
            key.includes('rollback-account'),
          ),
          resources: storage.sql
            .exec(
              'select "id" from "catalogMembership" where "id" = ?',
              resourceId,
            )
            .toArray(),
        })),
      ).toEqual({ transitions: [], resources: [] });
    } finally {
      await runInDurableObject(repo, (_instance, { storage }) => {
        vi.mocked(storage.sql.exec).mockRestore();
      });
    }
  },
  20000,
);
