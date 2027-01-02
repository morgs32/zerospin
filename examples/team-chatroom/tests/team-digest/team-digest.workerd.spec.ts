import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeSystem, makeSystemApi } from '@zerospin/sdk/server';
import { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import {
  getAggregateActorVersionRepo,
  getAggregateVersionChain,
  getServiceVersionChain,
} from '@zerospin/system-worker/ownerOperations/releaseRepoNamespaces';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
  readExecutingSystemSpec,
} from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/* oxlint-disable eslint/no-restricted-imports -- Inspect and pause Chain admission in the real system Worker. */
import { aggregateActorVersionRepoNameUtils } from '../../../../packages/system-worker/src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateChain } from '../../../../packages/system-worker/src/AggregateChain/AggregateChain.ts';
import { aggregateChainNameUtils } from '../../../../packages/system-worker/src/AggregateChain/aggregateChainName.ts';
import { ServiceChain } from '../../../../packages/system-worker/src/ServiceChain/ServiceChain.ts';
import { serviceChainNameUtils } from '../../../../packages/system-worker/src/ServiceChain/serviceChainName.ts';
import { SCHEDULER_ACTIVATION_KEY } from '../../../../packages/system-worker/src/SystemRepo/initialize/activateScheduling.ts';
import { PENDING_OWNER_INITIALIZATION } from '../../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts';
import { activateReleaseRetirements } from '../../../../packages/system-worker/tests/activateReleaseRetirements.ts';
/* oxlint-enable eslint/no-restricted-imports */
import { deferAlarm } from '../selection/deferAlarm.ts';

import { system } from './system.ts';

const window = { timeout: 20_000 };
const aggregateName = 'team';
const admit = AggregateChain.prototype.admitScheduledAggregateCommand;
const admitService = ServiceChain.prototype.admitScheduledServiceCommand;
type IOffer = Parameters<typeof admit>[0];
type IAdmission = Awaited<ReturnType<typeof admit>>['result'];

function rpc<A, E>(
  promise: Promise<Parameters<typeof readRpcEnvelope<A, E>>[0]>,
) {
  return promise.then(value => Effect.runPromise(readRpcEnvelope(value)));
}

function systemApi() {
  const secretKey = env.ZEROSPIN_SECRET_KEY;
  if (!secretKey) throw new Error('Missing fixture secret');
  return makeSystemApi({
    url: 'https://api.team-chatroom.zerospin.localhost',
    secretKey,
  });
}

function chainFor(aggregateId: string) {
  return env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(
      aggregateChainNameUtils.makeName({
        systemId: getInstanceSystemId(),
        aggregateName,
        aggregateId,
      }),
    ),
  );
}

async function evaluated(aggregateId: string, aggregateVersion: number) {
  const history = await Effect.runPromise(
    getAggregateVersionChain({
      key: {
        systemId: getInstanceSystemId(),
        aggregateId,
        aggregateName,
        aggregateVersion,
      },
    }),
  );
  return (await rpc(history.getEvaluatedCommandPage({ afterIndex: 0 }))).rows;
}

async function timers(
  aggregateId: string,
  aggregateVersion: 3 | 4,
  userId: string,
) {
  const actor =
    aggregateVersion === 4
      ? {
          actorName: 'digestMember',
          actorVersion: 1,
          identity: { userId },
        }
      : {
          actorName: 'member',
          actorVersion: aggregateVersion,
          identity: { userId },
        };
  const repo = await Effect.runPromise(
    getAggregateActorVersionRepo({
      key: {
        systemId: getInstanceSystemId(),
        aggregateName,
        aggregateId,
        aggregateVersion,
        ...actor,
      },
    }),
  );
  return (await rpc(repo.getRepoTableRows({ tableName: 'commandSchedules' })))
    .rows;
}

async function deliveries(aggregateId: string) {
  const { objects } = await env.BUCKET.list({
    prefix: `team-digest/${aggregateId}/`,
  });
  return Promise.all(
    objects.map(async ({ key }) => {
      const object = await env.BUCKET.get(key);
      if (!object) throw new Error('Missing recorded request');
      return object.json<{
        recipientId: string;
        throughIndex: number;
        flavor: string;
      }>();
    }),
  );
}

function dispatcher(scheduleDispatcher: number) {
  return makeSystem({
    ...system,
    aggregates: {
      ...system.aggregates,
      team: { ...system.aggregates.team, scheduleDispatcher },
    },
  });
}

function useServingSpec(spec: ReturnType<typeof makeSystemSpec>) {
  const previous = readExecutingSystemSpec();
  const ownerReleases = listPinnedOwnerReleases();
  const configure = (selection: typeof spec) => {
    env.ZEROSPIN_SYSTEM_SPEC_HASH = selection.hash;
    configureServingSystemSpec(
      JSON.stringify({ spec: selection, ownerReleases }),
    );
  };
  configure(spec);
  return { [Symbol.dispose]: () => configure(previous) };
}

beforeEach(async () => {
  const api = getNativeSystemApi(getInstanceSystemId());
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
});

afterEach(async () => {
  await reset();
});

it('requires a release that declares a scheduling hook and contract', () => {
  expect(() => dispatcher(1)).toThrow(/Schedule dispatcher/i);
});

it('replaces and cancels independent jobs and checks current Member eligibility without Sessions', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const aggregateId = 'independent-jobs';
  const team = systemApi().getAggregateApi(
    system.aggregates.team.releases[3],
    aggregateId,
  );
  const chain = chainFor(aggregateId);
  let allow = false;
  using attempts = vi
    .spyOn(AggregateChain.prototype, 'admitScheduledAggregateCommand')
    .mockImplementation(async function (this: AggregateChain, input) {
      if (input.aggregateId === aggregateId && !allow) {
        throw new Error('Hold before Chain admission');
      }
      return admit.call(this, input);
    });
  for (const userId of ['user_bob', 'user_carol', 'user_dan']) {
    expect(
      await Effect.runPromise(team.addTeamMember({ userId })),
    ).toMatchObject({ _tag: 'Success' });
  }
  expect(
    await Effect.runPromise(
      team.setTeamAdmin({ userId: 'user_bob', admin: true }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  const source = await vi.waitFor(async () => {
    const row = (await evaluated(aggregateId, 3)).find(
      command => command.aggregateIndex === 4,
    );
    if (!row) throw new Error('Missing scheduling evaluation');
    return row;
  }, window);
  const dueAt = new Date(source.outcome.finalizedAt).getTime() + 1000;
  for (const userId of ['user_bob', 'user_carol', 'user_dan']) {
    await expect
      .poll(() => timers(aggregateId, 3, userId), window)
      .toMatchObject([{ key: `digest/${userId}`, sourceIndex: 4, dueAt }]);
  }
  await expect
    .poll(
      () =>
        attempts.mock.calls.some(
          ([input]) =>
            input.aggregateId === aggregateId &&
            input.schedule.key === 'digest/team',
        ),
      window,
    )
    .toBe(true);
  expect(
    await Effect.runPromise(
      team.setTeamAdmin({ userId: 'user_carol', admin: true }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(
      team.setTeamAdmin({ userId: 'user_carol', admin: false }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(team.removeTeamMember({ userId: 'user_dan' })),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(() => timers(aggregateId, 3, 'user_bob'), window)
    .toMatchObject([{ key: 'digest/user_bob', sourceIndex: 5 }]);
  await expect
    .poll(() => timers(aggregateId, 3, 'user_carol'), window)
    .toEqual([]);

  const offer = attempts.mock.calls.find(
    ([input]) =>
      input.aggregateId === aggregateId && input.schedule.key === 'digest/team',
  )?.[0];
  if (!offer) throw new Error('Missing owner hook offer');
  // Use the original admission method to exercise refusals while the actual timer is held.
  allow = true;
  expect(
    (
      await chain.admitScheduledAggregateCommand({
        ...offer,
        hook: 'actor:admin',
        schedule: { key: 'undeclared-hook', sourceIndex: 4 },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  expect(
    (
      await chain.admitScheduledAggregateCommand({
        ...offer,
        commandName: 'setTeamAdmin',
        schedule: { key: 'undeclared-contract', sourceIndex: 4 },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  expect(
    (
      await chain.admitScheduledAggregateCommand({
        ...offer,
        aggregateVersion: 4,
        schedule: { key: 'inactive-dispatcher', sourceIndex: 4 },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-schedule-dispatcher-inactive' },
  });

  for (const version of [3, 4]) {
    await expect
      .poll(
        async () =>
          (await evaluated(aggregateId, version))
            .filter(row => row.origin === 'scheduled')
            .map(row => ({
              schedule: 'schedule' in row ? row.schedule : null,
              outcome: row.outcome,
            }))
            .sort((a, b) =>
              (a.schedule?.key ?? '').localeCompare(b.schedule?.key ?? ''),
            ),
        window,
      )
      .toMatchObject([
        {
          schedule: { key: 'digest/team', sourceIndex: 4 },
          outcome: { _tag: 'Success' },
        },
        {
          schedule: { key: 'digest/user_dan', sourceIndex: 4 },
          outcome: {
            _tag: 'Failure',
            failure: { code: 'digest-member-required' },
          },
        },
      ]);
  }
  await expect
    .poll(() => deliveries(aggregateId), window)
    .toEqual([{ recipientId: 'team', throughIndex: 4, flavor: 'incumbent' }]);
  const denied = (await evaluated(aggregateId, 3)).find(
    row => 'schedule' in row && row.schedule.key === 'digest/user_dan',
  );
  if (!denied) throw new Error('Missing ineligible digest evaluation');
  expect(
    await rpc(
      chain.getAggregateCommand({ aggregateIndex: denied.aggregateIndex }),
    ),
  ).toMatchObject({
    id: denied.id,
    aggregateVersion: 3,
    origin: 'scheduled',
    schedule: { key: 'digest/user_dan', sourceIndex: 4 },
    payload: JSON.stringify({
      recipientId: 'user_dan',
      throughIndex: 4,
      flavor: 'incumbent',
    }),
  });
  expect(denied).not.toHaveProperty('actorName');
  expect(denied).not.toHaveProperty('sessionId');
  expect(denied).not.toHaveProperty('nodeId');
  for (const userId of ['user_bob', 'user_carol']) {
    const actorRepo = Effect.runSync(
      getAggregateActorVersionRepo({
        key: {
          systemId: getInstanceSystemId(),
          aggregateName,
          aggregateId,
          aggregateVersion: 3,
          actorName: 'member',
          actorVersion: 3,
          identity: { userId },
        },
      }),
    );
    await expect
      .poll(async () => {
        const {
          rows: [head],
        } = await rpc(
          actorRepo.getRepoTableRows({ tableName: 'materializationHead' }),
        );
        return typeof head === 'object' &&
          head !== null &&
          'aggregateIndex' in head &&
          typeof head.aggregateIndex === 'number'
          ? head.aggregateIndex
          : -1;
      }, window)
      .toBeGreaterThanOrEqual(denied.aggregateIndex);
  }
  expect(
    await rpc(chain.getRepoTableRows({ tableName: 'nodeProducers' })),
  ).toMatchObject({ rows: [] });
}, 65_000);

it('resumes at the unacknowledged Actor page and delivers the successor schedule to Bob', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const aggregateId = 'before-admission';
  const chain = chainFor(aggregateId);
  const catalog = exports.SystemRepo.getByName('system');
  const pending = () =>
    runInDurableObject(catalog, (_, { storage: { kv } }) =>
      kv.get(PENDING_OWNER_INITIALIZATION),
    );
  const incumbentSpec = await rpc(catalog.getAcceptedSystemSpec());
  const team = systemApi().getAggregateApi(
    system.aggregates.team.releases[3],
    aggregateId,
  );
  const incumbent: { offer?: IOffer; switched: boolean } = { switched: false };
  let allowSuccessor = false;
  const offeredAt = new Map<string, number>();
  using noNodePush = vi.spyOn(
    AggregateChain.prototype,
    'admitFromAggregateNode',
  );
  using offers = vi
    .spyOn(AggregateChain.prototype, 'admitScheduledAggregateCommand')
    .mockImplementation(async function (this: AggregateChain, input) {
      if (input.aggregateId === aggregateId && input.aggregateVersion === 3) {
        if (incumbent.switched) return admit.call(this, input);
        if (input.schedule.key === 'digest/user_bob') incumbent.offer = input;
        throw new Error('Drop the incumbent offer before Chain admission');
      }
      const key = input.schedule.key;
      if (!offeredAt.has(key)) offeredAt.set(key, Date.now());
      if (input.aggregateId === aggregateId && !allowSuccessor) {
        throw new Error('Hold successor admission until activation recovers');
      }
      return admit.call(this, input);
    });
  expect(
    await Effect.runPromise(team.addTeamMember({ userId: 'user_bob' })),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(
      team.setTeamAdmin({ userId: 'user_bob', admin: true }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  const source = await vi.waitFor(async () => {
    const row = (await evaluated(aggregateId, 3)).find(
      command => command.aggregateIndex === 2,
    );
    if (!row) throw new Error('Missing scheduling evaluation');
    return row;
  }, window);
  const finalizedAt = new Date(source.outcome.finalizedAt).getTime();
  const sourceCommand = await rpc(
    chain.getAggregateCommand({ aggregateIndex: 2 }),
  );
  expect(sourceCommand).toMatchObject({
    id: source.id,
    origin: 'direct',
    outcome: { _tag: 'Success' },
  });
  await expect
    .poll(() => timers(aggregateId, 3, 'user_bob'), window)
    .toMatchObject([
      { key: 'digest/user_bob', sourceIndex: 2, dueAt: finalizedAt + 1000 },
    ]);
  await expect
    .poll(() => timers(aggregateId, 4, 'user_bob'), window)
    .toMatchObject([
      { key: 'digest/user_bob', sourceIndex: 2, dueAt: finalizedAt + 5000 },
    ]);
  await expect
    .poll(() => incumbent.offer, window)
    .toMatchObject({
      aggregateVersion: 3,
      hook: 'actor:member',
      schedule: { key: 'digest/user_bob', sourceIndex: 2 },
    });
  expect(
    await rpc(chain.getAggregateCommand({ aggregateIndex: 3 })),
  ).toBeNull();
  expect(await deliveries(aggregateId)).toEqual([]);
  const successor = makeSystemSpec({ system: dispatcher(4) });
  await runInDurableObject(catalog, (_, { storage }) => {
    deferAlarm(storage);
  });
  expect(
    (await catalog.registerSystemSpec({ spec: successor })).result,
  ).toMatchObject({ _tag: 'Success' });
  const activation = await pending();
  expect(activation).toMatchObject({ localAttemptId: expect.any(String) });
  if (!incumbent.offer) throw new Error('Missing incumbent offer');
  incumbent.switched = true;
  expect(
    (await chain.admitScheduledAggregateCommand(incumbent.offer)).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-schedule-dispatcher-inactive' },
  });
  expect(
    await rpc(chain.readScheduledCommandAdmission(incumbent.offer.schedule)),
  ).toBeNull();
  const offersBeforeRecovery = offers.mock.calls.length;
  using _serving = useServingSpec(successor);
  expect(successor.hash).not.toBe(incumbentSpec?.hash);
  const enroll = AggregateChain.prototype.enrollAggregateReleases;
  let interrupted = false;
  {
    using _interrupt = vi
      .spyOn(AggregateChain.prototype, 'enrollAggregateReleases')
      .mockImplementation(async function (this: AggregateChain) {
        const response = await enroll.call(this);
        if (
          this.key.aggregateId === aggregateId &&
          response.result._tag === 'Success'
        ) {
          interrupted = true;
          throw new Error(
            'Lose the Team Chain enrollment reply during activation',
          );
        }
        return response;
      });
    await expect(
      Effect.runPromise(getNativeSystemApi(getInstanceSystemId()).initialize()),
    ).rejects.toThrow('Native SystemApi.initialize failed');
    expect(interrupted).toBe(true);
    expect(await pending()).toEqual(activation);
    expect(await deliveries(aggregateId)).toEqual([]);
    await evictDurableObject(catalog);
    await evictDurableObject(chain);
    expect(await pending()).toEqual(activation);
  }
  // Registered Admin keys sort ahead of Bob's digest Actor and fill two pages.
  // The addressed release only wakes Actors with scheduled contracts.
  const registeredActors = (
    await rpc(
      catalog.getRepoRegistrations({ repoType: 'AggregateActorVersionRepo' }),
    )
  ).filter(registration => {
    const key = Effect.runSync(
      aggregateActorVersionRepoNameUtils.parseName(registration.repoName),
    );
    return key.aggregateId === aggregateId && key.aggregateVersion === 4;
  });
  const registeredActor = registeredActors.find(({ repoName }) => {
    const key = Effect.runSync(
      aggregateActorVersionRepoNameUtils.parseName(repoName),
    );
    return (
      key.actorName !== 'member' &&
      Object.values(key.identity).includes('user_bob')
    );
  });
  if (!registeredActor) {
    throw new Error('Missing Bob’s successor Actor registration');
  }
  const bobKey = Effect.runSync(
    aggregateActorVersionRepoNameUtils.parseName(registeredActor.repoName),
  );
  const admin = system.aggregates.team.releases[4].actors.admin;
  const padding = Array.from(
    { length: 201 },
    (_, index) => `paging-${String(index).padStart(3, '0')}`,
  );
  for (const userId of padding) {
    await rpc(
      catalog.registerRepo({
        systemSpecHash: successor.hash,
        registration: {
          repoType: 'AggregateActorVersionRepo',
          repoName: Effect.runSync(
            aggregateActorVersionRepoNameUtils.makeName({
              ...bobKey,
              actorName: 'admin',
              actorVersion: admin.version,
              identity: { userId },
            }),
          ),
          tableNames: registeredActor.tableNames,
        },
      }),
    );
  }
  const pagePrefix = 'team-scheduler-pages/' + aggregateId + '/';
  const pages = async () => {
    const { objects } = await env.BUCKET.list({ prefix: pagePrefix + 'page/' });
    return Promise.all(
      objects.map(async ({ key }) => {
        const page = await env.BUCKET.get(key);
        if (!page) throw new Error('Missing scheduler page ' + key);
        return page.json<readonly unknown[]>();
      }),
    );
  };
  await env.BUCKET.put(pagePrefix + 'observe', '');
  await env.BUCKET.put(pagePrefix + 'lose-reply', '');
  await runInDurableObject(catalog, (_, { storage }) => {
    deferAlarm(storage);
  });
  await expect(
    Effect.runPromise(getNativeSystemApi(getInstanceSystemId()).initialize()),
  ).rejects.toThrow('Native SystemApi.initialize failed');
  const interruptedPages = await pages();
  expect(interruptedPages.map(page => page.length)).toEqual([
    100,
    100,
    registeredActors.length + 1,
  ]);
  expect(interruptedPages[2]).toContainEqual(expect.objectContaining(bobKey));
  expect(await env.BUCKET.head(pagePrefix + 'lose-reply')).toBeNull();
  expect(await pending()).toEqual(activation);
  expect(await deliveries(aggregateId)).toEqual([]);

  // This physical Actor key sorts behind the paused owner cursor. Its digest
  // must run while the activation attempt is still waiting for its page reply.
  const lateId = 'aaa-late-team';
  const latePagePrefix = 'team-scheduler-pages/' + lateId + '/';
  await env.BUCKET.put(latePagePrefix + 'observe', '');
  const lateTeam = systemApi().getAggregateApi(
    system.aggregates.team.releases[4],
    lateId,
  );
  expect(
    await Effect.runPromise(lateTeam.addTeamMember({ userId: 'user_bob' })),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(
      lateTeam.setTeamAdmin({ userId: 'user_bob', admin: true }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(() => deliveries(lateId), window)
    .toContainEqual({
      recipientId: 'user_bob',
      throughIndex: 2,
      flavor: 'successor',
    });
  expect(await pending()).toEqual(activation);

  await evictDurableObject(catalog);
  expect(await runDurableObjectAlarm(catalog)).toBe(true);
  await expect.poll(pending, window).toBeUndefined();
  expect(await pages()).toEqual([...interruptedPages, interruptedPages[2]]);
  expect(
    (await env.BUCKET.list({ prefix: latePagePrefix + 'page/' })).objects,
  ).toEqual([]);
  allowSuccessor = true;
  const recoveredChain = chainFor(aggregateId);
  expect(recoveredChain.id.toString()).toBe(chain.id.toString());
  expect(await rpc(catalog.getAcceptedSystemSpec())).toMatchObject({
    hash: successor.hash,
    aggregates: { team: { scheduleDispatcher: 4 } },
  });
  expect(
    await rpc(recoveredChain.getAggregateCommand({ aggregateIndex: 2 })),
  ).toEqual(sourceCommand);
  await expect
    .poll(
      async () =>
        (await deliveries(aggregateId)).sort((a, b) =>
          a.recipientId.localeCompare(b.recipientId),
        ),
      window,
    )
    .toEqual([
      { recipientId: 'team', throughIndex: 2, flavor: 'successor' },
      { recipientId: 'user_bob', throughIndex: 2, flavor: 'successor' },
    ]);
  expect(offeredAt.get('digest/user_bob')).toBeGreaterThanOrEqual(
    finalizedAt + 5000,
  );
  const original = (await evaluated(aggregateId, 4)).find(
    row => 'schedule' in row && row.schedule.key === 'digest/user_bob',
  );
  if (!original) throw new Error('Missing successor original evaluation');
  const admitted = await rpc(
    chain.getAggregateCommand({ aggregateIndex: original.aggregateIndex }),
  );
  expect(admitted).toMatchObject({
    aggregateName,
    aggregateId,
    aggregateVersion: 4,
    origin: 'scheduled',
    id: original.id,
    schedule: { key: 'digest/user_bob', sourceIndex: 2 },
    payload: JSON.stringify({
      recipientId: 'user_bob',
      throughIndex: 2,
      flavor: 'successor',
    }),
  });
  for (const field of ['actorName', 'sessionId', 'nodeId', 'pushIndex']) {
    expect(admitted).not.toHaveProperty(field);
  }
  const { rows } = Schema.decodeUnknownSync(
    Schema.Struct({ rows: Schema.Array(Schema.Unknown) }),
  )(
    await rpc(
      chain.getRepoTableRows({ tableName: 'scheduledCommandAdmissions' }),
    ),
  );
  expect(
    rows.filter(
      row =>
        typeof row === 'object' &&
        row !== null &&
        'key' in row &&
        row.key === 'digest/user_bob',
    ),
  ).toEqual([
    {
      key: 'digest/user_bob',
      sourceIndex: 2,
      id: original.id,
      ownerIndex: original.aggregateIndex,
    },
  ]);
  await expect
    .poll(
      async () =>
        (await evaluated(aggregateId, 3)).filter(
          row => 'schedule' in row && row.schedule.key === 'digest/user_bob',
        ),
      window,
    )
    .toMatchObject([{ id: original.id, outcome: { _tag: 'Success' } }]);
  const postHandoffOffers = offers.mock.calls
    .slice(offersBeforeRecovery)
    .map(([offer]) => offer)
    .filter(offer => offer.aggregateId === aggregateId);
  expect(postHandoffOffers.every(offer => offer.aggregateVersion === 4)).toBe(
    true,
  );
  const bobOffer = postHandoffOffers.find(
    offer => offer.schedule.key === 'digest/user_bob',
  );
  if (!bobOffer) throw new Error('Missing successor offer for Bob');
  expect(
    (await chain.admitScheduledAggregateCommand(bobOffer)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: original.id, aggregateIndex: original.aggregateIndex },
  });
  expect(noNodePush).not.toHaveBeenCalled();
  expect(await deliveries(aggregateId)).toHaveLength(2);
  expect(
    await rpc(chain.readScheduledCommandAdmission(incumbent.offer.schedule)),
  ).toMatchObject({ id: original.id });
}, 80_000);

it('admits the same occurrence pair independently in a Service and two Teams', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  using serviceOffers = vi
    .spyOn(ServiceChain.prototype, 'admitScheduledServiceCommand')
    .mockImplementation(admitService);
  const ids: string[] = [];
  for (const aggregateId of ['north', 'south']) {
    const chain = chainFor(aggregateId);
    const team = systemApi().getAggregateApi(
      system.aggregates.team.releases[3],
      aggregateId,
    );
    expect(
      await Effect.runPromise(team.addTeamMember({ userId: 'user_bob' })),
    ).toMatchObject({ _tag: 'Success' });
    expect(
      await Effect.runPromise(
        team.setTeamAdmin({ userId: 'user_bob', admin: true }),
      ),
    ).toMatchObject({ _tag: 'Success' });
    await expect
      .poll(
        async () =>
          (await deliveries(aggregateId)).map(row => row.recipientId).sort(),
        window,
      )
      .toEqual(['team', 'user_bob']);
    const command = (await evaluated(aggregateId, 3)).find(
      row => 'schedule' in row && row.schedule.key === 'digest/user_bob',
    );
    if (!command) throw new Error('Missing Team digest');
    expect(
      await rpc(
        chain.getAggregateCommand({ aggregateIndex: command.aggregateIndex }),
      ),
    ).toMatchObject({
      aggregateId,
      id: command.id,
      schedule: { key: 'digest/user_bob', sourceIndex: 2 },
    });
    ids.push(command.id);
  }

  const serviceName = 'digest-service';
  const systemId = getInstanceSystemId();
  expect(
    await activateReleaseRetirements([{ serviceName, serviceVersion: 1 }]),
  ).toMatchObject({
    _tag: 'Failure',
    failure: {
      message:
        'Cannot designate retired Service digest-service@1 as schedule dispatcher.',
    },
  });
  const service = systemApi().getServiceApi(
    system.services[serviceName].releases[1],
  );
  expect(
    await Effect.runPromise(service.start({ recipientId: 'user_carol' })),
  ).toMatchObject({ _tag: 'Success' });
  expect(
    await Effect.runPromise(service.start({ recipientId: 'user_bob' })),
  ).toMatchObject({ _tag: 'Success' });
  const source = env.SERVICE_CHAIN.getByName(
    Effect.runSync(serviceChainNameUtils.makeName({ systemId, serviceName })),
  );
  const history = await Effect.runPromise(
    getServiceVersionChain({
      key: { systemId, serviceName, serviceVersion: 1 },
    }),
  );
  await expect
    .poll(
      async () =>
        (await rpc(history.getEvaluatedCommandPage({ afterIndex: 0 }))).rows,
      window,
    )
    .toMatchObject([
      { serviceIndex: 1, commandName: 'start' },
      { serviceIndex: 2, commandName: 'start' },
      {
        serviceIndex: 3,
        commandName: 'finish',
        origin: 'scheduled',
        outcome: { _tag: 'Success' },
      },
    ]);
  const admitted = await rpc(source.getServiceCommand({ serviceIndex: 3 }));
  expect(admitted).toMatchObject({
    serviceName,
    serviceVersion: 1,
    origin: 'scheduled',
    payload: JSON.stringify({ recipientId: 'user_bob' }),
    schedule: { key: 'digest/user_bob', sourceIndex: 2 },
  });
  expect(admitted).not.toHaveProperty('nodeId');
  expect(new Set([...ids, admitted?.id]).size).toBe(3);
  expect(serviceOffers.mock.calls[0]?.[0]).toMatchObject({
    serviceName,
    serviceVersion: 1,
    hook: 'owner',
    schedule: { key: 'digest/user_bob', sourceIndex: 2 },
  });
}, 70_000);

// Retirement permanently closes Team V3 within this Workerd fixture.
it('recovers a lost admission across handoff before evaluation and keeps the replacement', async () => {
  using _fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const aggregateId = 'after-admission';
  const chain = chainFor(aggregateId);
  const team = systemApi().getAggregateApi(
    system.aggregates.team.releases[3],
    aggregateId,
  );
  let allowBob = false;
  let lost: IAdmission | undefined;
  let offer: IOffer | undefined;
  using _attempts = vi
    .spyOn(AggregateChain.prototype, 'admitScheduledAggregateCommand')
    .mockImplementation(async function (this: AggregateChain, input) {
      if (input.aggregateId !== aggregateId) return admit.call(this, input);
      if (
        !allowBob ||
        input.schedule.key !== 'digest/user_bob' ||
        input.schedule.sourceIndex !== 3
      ) {
        throw new Error('Hold unrelated scheduled work');
      }
      const reply = await admit.call(this, input);
      if (input.aggregateVersion === 3 && reply.result._tag === 'Success') {
        offer ??= input;
        lost ??= reply.result;
        throw new Error('Discard the incumbent admission reply');
      }
      return reply;
    });
  for (const userId of ['user_bob', 'user_carol']) {
    expect(
      await Effect.runPromise(team.addTeamMember({ userId })),
    ).toMatchObject({ _tag: 'Success' });
  }
  expect(
    await Effect.runPromise(
      team.setTeamAdmin({ userId: 'user_bob', admin: true }),
    ),
  ).toMatchObject({ _tag: 'Success' });
  await expect
    .poll(() => timers(aggregateId, 4, 'user_bob'), window)
    .toMatchObject([{ key: 'digest/user_bob', sourceIndex: 3 }]);

  // Admit the next source at position 4, then hold both originals. This
  // lets Chain admit the digest at position 5 before the source replaces it.
  const hold = (index: number) => `hold-team-digest/${aggregateId}/${index}`;
  await env.BUCKET.put(hold(4), 'hold');
  await env.BUCKET.put(hold(5), 'hold');
  const nextSource = Effect.runFork(
    team.setTeamAdmin({ userId: 'user_carol', admin: true }),
  );
  try {
    await expect
      .poll(() => rpc(chain.getAggregateCommand({ aggregateIndex: 4 })), window)
      .toMatchObject({ commandName: 'setTeamAdmin', outcome: null });
    allowBob = true;
    await expect
      .poll(() => lost, window)
      .toMatchObject({ _tag: 'Success', success: { aggregateIndex: 5 } });
    const frozen = () => ({ lost, offer });
    const admission = frozen();
    if (
      !admission.lost ||
      admission.lost._tag !== 'Success' ||
      !admission.offer
    ) {
      throw new Error('Missing frozen Chain admission');
    }
    const admitted = {
      id: admission.lost.success.id,
      aggregateIndex: 5,
      aggregateVersion: 3,
      origin: 'scheduled',
      schedule: { key: 'digest/user_bob', sourceIndex: 3 },
      payload: JSON.stringify({
        recipientId: 'user_bob',
        throughIndex: 3,
        flavor: 'incumbent',
      }),
    };
    expect(
      await rpc(chain.getAggregateCommand({ aggregateIndex: 5 })),
    ).toMatchObject({ ...admitted, outcome: null });
    await env.BUCKET.delete(hold(4));
    for (const version of [3, 4] as const) {
      await expect
        .poll(() => timers(aggregateId, version, 'user_bob'), window)
        .toMatchObject([{ key: 'digest/user_bob', sourceIndex: 4 }]);
    }
    const catalog = env.SYSTEM_REPO.getByName('system');
    const successor = makeSystemSpec({ system: dispatcher(4) });
    expect(
      (await catalog.registerSystemSpec({ spec: successor })).result,
    ).toMatchObject({ _tag: 'Success' });
    using _serving = useServingSpec(successor);
    expect(
      (
        await chain.admitScheduledAggregateCommand({
          ...admission.offer,
          aggregateVersion: 4,
          hook: 'actor:digestMember',
          payload: JSON.stringify({
            recipientId: 'user_bob',
            throughIndex: 3,
            flavor: 'successor',
          }),
        })
      ).result,
    ).toEqual(admission.lost);
    expect(
      await rpc(chain.getAggregateCommand({ aggregateIndex: 5 })),
    ).toMatchObject({ ...admitted, outcome: null });
    expect(
      await rpc(chain.getAggregateCommand({ aggregateIndex: 6 })),
    ).toBeNull();
    expect(await deliveries(aggregateId)).toEqual([]);
    await env.BUCKET.delete(hold(5));
    for (const version of [3, 4] as const) {
      await expect
        .poll(
          async () =>
            (await evaluated(aggregateId, version)).filter(
              row =>
                'schedule' in row && row.schedule.key === 'digest/user_bob',
            ),
          window,
        )
        .toMatchObject([{ ...admitted, outcome: { _tag: 'Success' } }]);
      expect(await timers(aggregateId, version, 'user_bob')).toMatchObject([
        { key: 'digest/user_bob', sourceIndex: 4 },
      ]);
    }
    await expect
      .poll(() => deliveries(aggregateId), window)
      .toEqual([
        { recipientId: 'user_bob', throughIndex: 3, flavor: 'incumbent' },
      ]);
    await Effect.runPromise(
      getNativeSystemApi(getInstanceSystemId()).initialize(),
    );
    const formerDispatcher = { aggregateName, aggregateVersion: 3 };
    expect(await activateReleaseRetirements([formerDispatcher])).toMatchObject({
      _tag: 'Success',
    });
    await expect
      .poll(
        async () => (await catalog.retireReleases([formerDispatcher])).result,
        window,
      )
      .toMatchObject({ _tag: 'Success', success: { status: 'retired' } });
    expect(await timers(aggregateId, 4, 'user_bob')).toMatchObject([
      { key: 'digest/user_bob', sourceIndex: 4 },
    ]);
  } finally {
    await env.BUCKET.delete([hold(4), hold(5)]);
    await Effect.runPromise(Fiber.interrupt(nextSource));
  }
}, 80_000);

it('preserves a successor scheduler page when a superseded local attempt replies', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  await runInDurableObject(catalog, (_, { storage }) => {
    deferAlarm(storage);
  });
  const checkpoint = () =>
    runInDurableObject(catalog, (_, { storage: { kv } }) => ({
      scheduler: kv.get(SCHEDULER_ACTIVATION_KEY),
      owner: kv.get(PENDING_OWNER_INITIALIZATION),
    }));
  const api = getNativeSystemApi(getInstanceSystemId());
  const successorSpec = makeSystemSpec({ system: dispatcher(4) });
  const control = 'digest-scheduler-reply/control';
  const phase = (name: 'incumbent' | 'successor') => {
    const prefix = 'digest-scheduler-reply/' + name + '/';
    return {
      select: () => env.BUCKET.put(control, name),
      reconciled: () =>
        expect
          .poll(() => env.BUCKET.head(prefix + 'reconciled'), window)
          .not.toBeNull(),
      reply: () => env.BUCKET.put(prefix + 'reply', ''),
    };
  };
  const incumbent = phase('incumbent');
  const successor = phase('successor');
  await incumbent.select();
  try {
    const stale = Effect.runPromise(api.initialize());
    await Promise.race([
      incumbent.reconciled(),
      stale.then(() =>
        expect.fail('Incumbent finished before its scheduler reply'),
      ),
    ]);
    const first = await checkpoint();
    expect(first.owner).toBeDefined();

    await rpc(catalog.registerSystemSpec({ spec: successorSpec }));
    using _serving = useServingSpec(successorSpec);
    await successor.select();
    const current = Effect.runPromise(api.initialize());
    try {
      await Promise.race([
        successor.reconciled(),
        current.then(() =>
          expect.fail('Successor finished before its scheduler reply'),
        ),
      ]);
      const second = await checkpoint();
      expect(second).toMatchObject({
        owner: { hash: successorSpec.hash },
        scheduler: { page: { actorNames: [] } },
      });
      expect(second.owner).not.toEqual(first.owner);
      expect(second.scheduler).not.toEqual(first.scheduler);

      await incumbent.reply();
      await expect(stale).rejects.toThrow(
        'is not the currently registered selection',
      );
      expect(await checkpoint()).toEqual(second);
    } finally {
      await successor.reply();
    }
    await current;
    expect(await checkpoint()).toEqual({
      owner: undefined,
      scheduler: undefined,
    });
  } finally {
    await env.BUCKET.delete(control);
    await Promise.all([incumbent.reply(), successor.reply()]);
  }
}, 30_000);
