import {
  makeQueryDbVersion,
  prepareReadQuery,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import type { IReadQueryResult } from '@zerospin/core/models/reads/ReadQuerySchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { System } from '@zerospin/core/system/System';
import type { IRpcEnvelope } from '@zerospin/logger';
import { materializeCommandTx } from '@zerospin/owner-release-worker/ServiceVersionRepo/materializeCommandTx';
import type { IServiceVersionRepoInstance } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import type { IServiceCommandOccurrence } from '../../src/ServiceChain/types.ts';
import type { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { requireAuthoredWorkerConfig } from '../../src/workerConfiguration/workerConfiguration.ts';
import { evaluationClock } from '../command-evaluation-clock/evaluationClock.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import { evaluation } from './observeTimeV2.ts';
import { system } from './system.ts';

const it = testIn('service-time');
const testReplayClock = testIn('service-time-replay-clock');

declare global {
  namespace Cloudflare {
    interface Env {
      TIMED_REPLAY_REPO: DurableObjectNamespace<IServiceVersionRepoInstance>;
      TIMED_REPLAY_HISTORY: DurableObjectNamespace<ServiceVersionChain>;
    }
  }
}

beforeEach(async () => {
  evaluation.times.length = 0;
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('replays reservations at their original time but refuses new ones at expiry', async () => {
  const systemId = getInstanceSystemId();
  const source = env.SERVICE_CHAIN.getByName(`sc_${systemId}/reservations`);
  const repo = env.SERVICE_VERSION_REPO.getByName(
    `svr_${systemId}/reservations/1`,
  );
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${systemId}/reservations/1`,
  );
  const parallel = env.TIMED_REPLAY_REPO.getByName(
    `svr_${systemId}/reservations/2`,
  );
  const parallelHistory = env.TIMED_REPLAY_HISTORY.getByName(
    `svc_${systemId}/reservations/2`,
  );
  const readRows = () =>
    runInDurableObject(repo, ({ db }) =>
      db.select().from(reservation.drizzleSchema).all(),
    );
  const queries = makeQueryDbVersion({ models: { reservation } });
  const all = prepareReadQuery(queries.findMany(reservation));
  const active = () =>
    prepareReadQuery(
      queries.findMany(reservation, {
        where: { expiresAt: { gt: Date.now() } },
      }),
    );
  async function readReservations(
    owner: typeof repo | typeof parallel,
    query: typeof all,
  ) {
    const { result }: IRpcEnvelope<IReadQueryResult> =
      await owner.executeServiceQuery(query.request);
    if (result._tag === 'Failure') throw new Error(JSON.stringify(result));
    return query.mapRows(result.success.rows);
  }
  const published = (
    chain: typeof history | typeof parallelHistory,
    serviceIndex: number,
  ) =>
    vi.waitUntil(async () => {
      const { result } = await chain.getEvaluatedCommand({ serviceIndex });
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result));
      return result.success;
    });

  expect((await source.executeCommandsThrough(0)).result._tag).toBe('Success');
  const now = Date.UTC(2040, 0, 1);
  const expiresAt = now + 1;
  const liveTime = vi.spyOn(Date, 'now').mockReturnValue(now);
  const command = {
    commandName: 'createTimedReservation',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId: 'rsv_before', expiresAt }),
    serviceName: 'reservations',
    serviceVersion: 1,
    kind: 'actor' as const,
    actorName: 'system' as const,
    actorVersion: 1,
    origin: 'system' as const,
  };
  const { result: first } = await source.admitDirectCommand({ command });
  if (first._tag === 'Failure') expect.fail(JSON.stringify(first));
  expect(first.success.serviceIndex).toBe(1);
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  const original = await published(history, 1);
  expect(original.id).toBe(first.success.id);
  expect(original.outcome).toEqual({
    finalizedAt: new Date(now),
    result: {
      _tag: 'Success',
      success: {
        currentTimeMillis: now,
        currentTimeNanos: String(BigInt(now) * 1_000_000n),
      },
    },
  });
  const committed = await readRows();
  expect(committed).toEqual([
    {
      id: 'rsv_before',
      expiresAt,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    },
  ]);
  expect(await readReservations(repo, active())).toEqual(committed);

  liveTime.mockReturnValue(expiresAt);
  await evictDurableObject(repo);
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  expect(await readRows()).toEqual(committed);
  expect(await readReservations(repo, active())).toEqual([]);

  const { result: second } = await source.admitDirectCommand({
    command: {
      ...command,
      payload: JSON.stringify({ reservationId: 'rsv_after', expiresAt }),
    },
  });
  if (second._tag === 'Failure') expect.fail(JSON.stringify(second));
  expect(second.success.serviceIndex).toBe(2);
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  const expired = await published(history, 2);
  expect(expired.id).toBe(second.success.id);
  expect(expired.outcome).toMatchObject({
    finalizedAt: new Date(expiresAt),
    result: { _tag: 'Failure', failure: { code: 'reservation-expired' } },
  });
  expect(expired.operations).toEqual([]);
  expect(await readRows()).toEqual(committed);

  using replay = await parallel.replayCommandsFanoutSubscriber({
    systemId,
    serviceName: 'reservations',
  });
  expect((await replay.catchup()).result._tag).toBe('Success');
  expect(await published(parallelHistory, 2)).toEqual(expired);
  expect(await published(parallelHistory, 1)).toEqual(original);
  expect(await readReservations(parallel, all)).toEqual(committed);
  expect(await readReservations(parallel, active())).toEqual([]);
  expect((await replay.catchup()).result._tag).toBe('Success');
  expect(await readReservations(parallel, all)).toEqual(committed);
}, 20_000);

const clockInput = {
  id: 'cmd_time',
  commandName: 'observeTime',
  serviceName: 'reservations',
  serviceIndex: 1,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
  payload: '{}',
} as const;
const fresh = { mode: 'original' } as const;
const replayInput = { mode: 'replay', retainedCommand: null } as const;
testReplayClock.each([
  [{ serviceName: 'other' }, 'service-command-owner-mismatch', fresh],
  [{ serviceVersion: 1 }, 'service-original-version-mismatch', fresh],
  [{ serviceVersion: 1 }, 'service-replay-command-pending', replayInput],
  [{ serviceIndex: 0 }, 'service-execution-gap', fresh],
  [{ serviceIndex: 1.5 }, 'service-execution-gap', fresh],
  [{ serviceIndex: 2 }, 'service-execution-gap', fresh],
  [{ contractVersion: 0 }, 'service-input-invalid', fresh],
  [
    {
      kind: 'continuation',
      origin: 'external',
      branch: 'onSuccess',
      externalOrigin: { parentCommandId: 'cmd_parent', operationIndex: 0 },
      payload: null,
    },
    'service-command-payload-failure-missing',
    fresh,
  ],
] as const)(
  'rejects Service materialization with %j (%s)',
  async (changed, code, input) => {
    const repo = env.SERVICE_VERSION_REPO.getByName(
      `svr_${getInstanceSystemId()}/reservations/2`,
    );
    await runInDurableObject(repo, async ({ db, schema, key, repoAlarms }) => {
      const read = () => ({
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
        reservations: db.select().from(reservation.drizzleSchema).all(),
      });
      const before = read();
      const exit =
        await requireAuthoredWorkerConfig().managedRuntime.runPromise(
          materializeCommandTx(db, {
            ...input,
            key,
            commitWithRecovery: repoAlarms.commitWithRecovery,
            serviceRelease: system.services.reservations.releases[2],
            row: {
              ...clockInput,
              contractVersion: 2,
              serviceVersion: 2,
              outcome: null,
              ...changed,
            },
          }).pipe(Effect.provideService(System, system), Effect.exit),
        );
      expect(Exit.findError(exit)).toMatchObject({ success: { code } });
      expect(evaluation.times).toEqual([]);
      expect(read()).toEqual(before);
    });
  },
);

testReplayClock.each(['original', 'replay'] as const)(
  'freezes Service evaluation at finalizedAt during %s evaluation',
  async mode => {
    const repo = env.SERVICE_VERSION_REPO.getByName(
      `svr_${getInstanceSystemId()}/reservations/2`,
    );
    const occurrence: IServiceCommandOccurrence = {
      ...clockInput,
      contractVersion: mode === 'original' ? 2 : 1,
      serviceVersion: mode === 'original' ? 2 : 1,
      outcome:
        mode === 'original'
          ? null
          : {
              finalizedAt: new Date(1_000),
              result: { _tag: 'Success', success: 1_000 },
            },
    };
    const wallTime = mode === 'original' ? 1_000 : 90_000;
    const evaluated = await runInDurableObject(repo, instance =>
      requireAuthoredWorkerConfig().managedRuntime.runPromise(
        Clock.clockWith(liveClock =>
          Effect.gen(function* () {
            const command = yield* materializeCommandTx(instance.db, {
              commitWithRecovery: instance.repoAlarms.commitWithRecovery,
              row: occurrence,
              serviceRelease: system.services.reservations.releases[2],
              key: instance.key,
              ...(mode === 'original' ? fresh : replayInput),
            });
            return { command, liveTime: yield* Clock.currentTimeMillis };
          }).pipe(
            Effect.provideService(System, system),
            Effect.provideService(
              Clock.Clock,
              evaluationClock(liveClock, wallTime, 90_000),
            ),
          ),
        ),
      ),
    );
    expect(evaluation.times).toEqual([
      ...(mode === 'replay' ? [{ phase: 'adapter', millis: 1_000 }] : []),
      { phase: 'guard', millis: 1_000 },
      { phase: 'program', millis: 1_000 },
    ]);
    expect(evaluated.command).toMatchObject({
      ...occurrence,
      outcome: {
        result: { _tag: 'Success', success: 1_000 },
        finalizedAt: new Date(1_000),
      },
    });
    expect(evaluated.liveTime).toBe(90_000);
  },
  20_000,
);
