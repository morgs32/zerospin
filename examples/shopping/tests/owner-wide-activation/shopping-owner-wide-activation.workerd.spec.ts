import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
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
import { ServiceVersionChain } from '@zerospin/system-worker/ServiceVersionChain/ServiceVersionChain';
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

// oxlint-disable-next-line eslint/no-restricted-imports -- Inspect the selected publications offered to Service sockets.
import { getServiceActorChain } from '../../../../packages/system-worker/src/ServiceActorChain/getServiceActorChain.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the normal native Service Session admission.
import { ServiceApi } from '../../../../packages/system-worker/src/ServiceApi/ServiceApi.ts';
import { testIn } from '../../../../packages/system-worker/tests/workerdProject.ts';

import { cartObserverV1 } from './cartObserverV1.ts';
import { catalogMemberV1 } from './catalogMemberV1.ts';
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
    const appliedWithdrawals = new Set<number>();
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
          if (!wanted && reply.result._tag === 'Success') {
            appliedWithdrawals.add(through);
          }
          return reply;
        },
      );

    let failedRead = false;
    let attemptedActivity = false;
    await runInDurableObject(west, (_instance, { storage }) => {
      const exec = storage.sql.exec.bind(storage.sql);
      vi.spyOn(storage.sql, 'exec').mockImplementation((query, ...args) => {
        if (
          query.includes('from "catalogActivity"') &&
          query.includes('where') &&
          args.includes(2)
        ) {
          failedRead = true;
          throw new Error('Fixture rejected the required activity read');
        }
        if (failedRead && query.startsWith('insert into "catalogActivity"')) {
          attemptedActivity = true;
        }
        return exec(query, ...args);
      });
    });
    const activity = async () => {
      const response = await west.getRepoTableRows({
        tableName: 'catalogActivity',
      });
      return Schema.decodeUnknownSync(
        Schema.Struct({ rows: Schema.Array(Schema.Unknown) }),
      )(await Effect.runPromise(readRpcEnvelope(response))).rows;
    };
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
      await expect.poll(() => attemptedActivity, { timeout: 8000 }).toBe(true);
      expect(failedRead).toBe(true);
      expect(await activity()).toEqual([]);
      expect(
        await west.getRepoTableRows({ tableName: 'materializationHead' }),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: { rows: [{ serviceIndex: 0 }] },
        },
      });
      await runInDurableObject(west, (_instance, { storage }) => {
        vi.mocked(storage.sql.exec).mockRestore();
      });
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
      await runInDurableObject(west, (_instance, { storage }) => {
        if (vi.isMockFunction(storage.sql.exec)) {
          vi.mocked(storage.sql.exec).mockRestore();
        }
      });
      releaseWestGrant.resolve();
      releaseWestWithdrawal.resolve();
    }
    expect(await activity()).toMatchObject([{ position: 2 }]);
    const westKey = { ...actorKey, identity: { userId, region: 'west' } };
    const westHistory = Effect.runSync(getServiceActorChain({ key: westKey }));
    await expect
      .poll(
        () =>
          westHistory.readExposedCommands({
            sourceKey: westKey,
            afterIndex: 0,
            throughIndex: 3,
            limit: 3,
          }),
        { timeout: 8000 },
      )
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: [
            { serviceIndex: 1, delta: { upserted: [], deleted: [] } },
            {
              serviceIndex: 2,
              delta: {
                upserted: expect.arrayContaining([
                  expect.objectContaining({
                    modelName: 'catalogActivity',
                    position: 2,
                  }),
                ]),
              },
            },
            {
              serviceIndex: 3,
              delta: {
                upserted: [],
                deleted: expect.arrayContaining([
                  expect.objectContaining({ modelName: 'catalogActivity' }),
                ]),
              },
            },
          ],
        },
      });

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

    const sessionName = 'catalogMember';
    const { authentication, claimsSchema, exposedModels, contracts } =
      catalogMemberV1;
    const address = {
      actorName: catalogMemberV1.name,
      actorVersion: catalogMemberV1.version,
    };
    const openSession = async (region: 'east' | 'visitor') => {
      const access = await new ServiceApi({
        systemName: system.name,
        ...owner,
      }).admit({ ...address, credentials: { region } });
      return access.authorize({
        sessionName,
        serviceSessionLock: makeServiceSessionLock({
          kind: 'service',
          ...owner,
          ...address,
          sessionName,
          identity: authentication.identity,
          claimsSchema,
          models: exposedModels,
          modelNames: Object.keys(exposedModels),
          contracts,
        }),
      });
    };
    const session = await openSession('east');
    const snapshotRequest: Parameters<typeof session.getSnapshot>[0] = {
      args: [{ nodeId: null }],
      traceContext: null,
    };
    expect((await session.getSnapshot(snapshotRequest)).result).toMatchObject({
      _tag: 'Success',
      success: {
        resources: expect.arrayContaining([
          expect.objectContaining({
            modelName: 'catalogActivity',
            position: 1,
          }),
          expect.objectContaining({
            modelName: 'catalogActivity',
            position: 3,
          }),
        ]),
      },
    });
    const openSocket = async (connection: typeof session) => {
      const { result: ticket } = await connection.createWebSocketTicket({
        args: [{ serviceVersion: owner.serviceVersion }],
        traceContext: null,
      });
      if (ticket._tag === 'Failure') expect.fail(ticket.failure.code);
      const upgrade = await env.SYSTEM_REPO.getByName('system').fetch(
        new Request(
          `https://system/ws-service-session-commands?ticket=${ticket.success.ticket}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      );
      expect(upgrade.status).toBe(101);
      const socket = upgrade.webSocket;
      if (!socket) expect.fail('Expected a Marketplace Session socket');
      socket.accept();
      return socket;
    };
    const socket = await openSocket(session);
    using _connection = {
      [Symbol.dispose]() {
        if (socket.readyState === 1) socket.close(1000);
      },
    };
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
      .poll(() => appliedWithdrawals.has(4), { timeout: 8000 })
      .toBe(true);
    for (const { result } of [
      await session.getSnapshot(snapshotRequest),
      await session.createWebSocketTicket({
        args: [{ serviceVersion: owner.serviceVersion }],
        traceContext: null,
      }),
    ]) {
      expect(result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-access-revoked' },
      });
      expect(result).not.toHaveProperty('success');
    }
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
    const setSessionDemand = ServiceActorVersionRepo.prototype.setSessionDemand;
    let droppedCloseReply = false;
    using withdrawDemand = vi
      .spyOn(ServiceActorVersionRepo.prototype, 'setSessionDemand')
      .mockImplementationOnce(
        async function (this: ServiceActorVersionRepo, connectionId, wanted) {
          expect(wanted).toBe(false);
          await setSessionDemand.call(this, connectionId, wanted);
          droppedCloseReply = true;
          throw new Error('Fixture lost the Session close acknowledgement');
        },
      );
    socket.close(1000);
    await expect.poll(() => droppedCloseReply, { timeout: 8000 }).toBe(true);
    const transport = Effect.runSync(
      getServiceActorChain({
        key: { ...actorKey, identity: { userId, region: 'east' } },
      }),
    );
    await evictDurableObject(transport);
    await expect.poll(subscribers, { timeout: 8000 }).toEqual([]);
    await expect
      .poll(() => withdrawDemand.mock.calls.length, { timeout: 8000 })
      .toBe(2);
    expect(
      await east.getRepoTableRows({ tableName: 'materializationHead' }),
    ).toMatchObject({
      result: { _tag: 'Success', success: { rows: [{ serviceIndex: 5 }] } },
    });

    const localChain = Effect.runSync(
      ServiceVersionChain.getRepo({ key: owner }),
    );
    expect(
      await localChain.withdrawActorSubscription({
        actorName: '',
        actorVersion: address.actorVersion,
        identity: { userId, region: 'east' },
      }),
    ).toMatchObject({
      result: {
        _tag: 'Failure',
        failure: { code: 'actor-subscription-withdrawal-invalid' },
      },
    });
    await expect
      .poll(() => chain.getRepoTableRows({ tableName }), { timeout: 8000 })
      .toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            rows: [{ ...serviceSubscriber, acknowledgedServiceIndex: 5 }],
          },
        },
      });
    await runInDurableObject(localChain, (_instance, { storage }) => {
      const setAlarm = storage.setAlarm.bind(storage);
      vi.spyOn(storage, 'setAlarm').mockImplementation(() =>
        setAlarm(Date.now() + 60_000),
      );
    });
    try {
      // The new feed starts at the retained position even though position 6
      // has already been evaluated and published.
      for (const active of [true, false, false]) {
        const outcome = await source.executeDirectCommand({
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
              active,
            }),
          },
        });
        expect(outcome.result).toMatchObject({
          _tag: 'Success',
          success: { _tag: 'Success' },
        });
        if (active) {
          await expect
            .poll(subscribers, { timeout: 8000 })
            .toEqual([subscriber('east', 5)]);
          await runDurableObjectAlarm(localChain);
          await expect
            .poll(subscribers, { timeout: 8000 })
            .toEqual([subscriber('east', 6)]);
          expect((await session.getSnapshot(snapshotRequest)).result._tag).toBe(
            'Success',
          );
          const eastKey = { ...actorKey, identity: { userId, region: 'east' } };
          const eastHistory = Effect.runSync(
            getServiceActorChain({ key: eastKey }),
          );
          await expect
            .poll(
              () =>
                eastHistory.readExposedCommands({
                  sourceKey: eastKey,
                  afterIndex: 4,
                  throughIndex: 6,
                  limit: 2,
                }),
              { timeout: 8000 },
            )
            .toMatchObject({
              result: {
                _tag: 'Success',
                success: [
                  { serviceIndex: 5, delta: { upserted: [], deleted: [] } },
                  {
                    serviceIndex: 6,
                    delta: {
                      upserted: expect.arrayContaining([
                        expect.objectContaining({
                          modelName: 'catalogActivity',
                          position: 1,
                        }),
                      ]),
                    },
                  },
                ],
              },
            });
        }
      }
      await expect
        .poll(() => appliedWithdrawals.has(7), { timeout: 8000 })
        .toBe(true);
      const rows = await Promise.all(
        [7, 8].map(serviceIndex =>
          vi.waitUntil(async () => {
            const response = await chain.getEvaluatedCommand({ serviceIndex });
            return Effect.runPromise(readRpcEnvelope(response));
          }, 8000),
        ),
      );
      const page = { rows: rows.filter(row => row !== null), lastIndex: 8 };
      expect(page.rows.map(row => row.serviceIndex)).toEqual([7, 8]);
      using receiver = await east.actorVersionRepoFanoutSubscriber(owner);
      expect(await receiver.receive(page)).toMatchObject({
        result: { _tag: 'Failure', failure: { code: 'actor-demand-inactive' } },
      });
      await expect.poll(subscribers, { timeout: 8000 }).toEqual([]);
      expect(
        await east.getRepoTableRows({ tableName: 'materializationHead' }),
      ).toMatchObject({
        result: { _tag: 'Success', success: { rows: [{ serviceIndex: 7 }] } },
      });
    } finally {
      await runInDurableObject(localChain, (_instance, { storage }) => {
        vi.mocked(storage.setAlarm).mockRestore();
      });
    }
    const visitor = await openSession('visitor');
    expect(await subscribers()).toEqual([]);
    const visitorSocket = await openSocket(visitor);
    try {
      await expect
        .poll(subscribers, { timeout: 8000 })
        .toEqual([subscriber('visitor', 8)]);
    } finally {
      visitorSocket.close(1000);
    }
    await expect.poll(subscribers, { timeout: 8000 }).toEqual([]);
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
