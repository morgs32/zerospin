import { it } from '@effect/vitest';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { makeAggregateReleaseWorker } from '@zerospin/owner-release-worker/AggregateReleaseWorker';
import { makeServiceReleaseWorker } from '@zerospin/owner-release-worker/ServiceReleaseWorker';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';

import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import {
  getAggregateActorVersionArchive,
  getAggregateActorVersionChain,
  getAggregateActorVersionRepo,
  getAggregateVersionArchive,
  getAggregateVersionChain,
  getServiceActorVersionArchive,
  getServiceActorVersionChain,
  getServiceActorVersionRepo,
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { accountV1 } from '../declarations/aggregates/accountV1.ts';

import { reservationsV1 } from './reservationsV1.ts';

vi.mock('partyserver', () => ({ Server: class {} }));
vi.mock('cloudflare:workers', () => ({
  env: {},
  DurableObject: class {},
  WorkerEntrypoint: class {},
  RpcTarget: class {},
}));

const config = { systemName: 'test', systemSpecHash: 'a'.repeat(64) };
const { AggregateReleaseWorker } = makeAggregateReleaseWorker(
  accountV1,
  config,
);
const { ServiceReleaseWorker } = makeServiceReleaseWorker(
  reservationsV1,
  config,
);
const context: ExecutionContext = {
  waitUntil: vi.fn(),
  passThroughOnException: vi.fn(),
  abort: vi.fn(),
  props: {},
  get tracing(): never {
    throw new Error('Unexpected tracing');
  },
};
const account = { aggregateName: 'account', aggregateVersion: 1 };
const reservations = { serviceName: 'reservations', serviceVersion: 1 };
const systemId = 'sys_instance';
const aggregate = { ...account, systemId, aggregateId: 'acc_one' };
const service = { ...reservations, systemId };
const actor = { actorVersion: 2, projection: { userId: 'alice' } };
const viewer = { ...aggregate, ...actor, actorName: 'viewer' };
const operator = { ...service, ...actor, actorName: 'operator' };
const projection = JSON.stringify(actor.projection);
const aggregatePath = 'sys_instance/acc_one/account/1';
const servicePath = 'sys_instance/reservations/1';
const viewerPath = `${aggregatePath}/viewer/2/${projection}`;
const operatorPath = `${servicePath}/operator/2/${projection}`;

beforeEach(() => {
  Object.assign(env, {
    SYSTEM_REPO: { idFromName: () => 'instance' },
    ZEROSPIN_VERSION_METADATA: { id: 'owner' },
    [getOwnerReleaseBindingName(account)]: new AggregateReleaseWorker(
      context,
      env,
    ),
    [getOwnerReleaseBindingName(reservations)]: new ServiceReleaseWorker(
      context,
      env,
    ),
  });
});

afterEach(() => {
  for (const key of Object.keys(env)) Reflect.deleteProperty(env, key);
});

describe('Pinned release storage', () => {
  it.effect.each([
    [
      account,
      'AGGREGATE_VERSION_REPO',
      getAggregateVersionRepo({ key: aggregate }),
      `avr_${aggregatePath}`,
    ],
    [
      account,
      'AGGREGATE_VERSION_CHAIN',
      getAggregateVersionChain({ key: aggregate }),
      `avc_${aggregatePath}`,
    ],
    [
      account,
      'AGGREGATE_VERSION_ARCHIVE',
      getAggregateVersionArchive({
        key: { ...aggregate, firstAggregateIndex: 8 },
      }),
      `ava_${aggregatePath}/8`,
    ],
    [
      account,
      'AGGREGATE_ACTOR_VERSION_REPO',
      getAggregateActorVersionRepo({
        key: {
          ...aggregate,
          actorName: 'viewer',
          actorVersion: actor.actorVersion,
          identity: actor.projection,
        },
      }),
      `aavr_${viewerPath}`,
    ],
    [
      account,
      'AGGREGATE_ACTOR_VERSION_CHAIN',
      getAggregateActorVersionChain({ key: viewer }),
      `aavc_${viewerPath}`,
    ],
    [
      account,
      'AGGREGATE_ACTOR_VERSION_ARCHIVE',
      getAggregateActorVersionArchive({
        key: { ...viewer, firstAggregateIndex: 9 },
      }),
      `aava_${viewerPath}/9`,
    ],
    [
      reservations,
      'SERVICE_VERSION_REPO',
      getServiceVersionRepo({ key: service }),
      `svr_${servicePath}`,
    ],
    [
      reservations,
      'SERVICE_VERSION_CHAIN',
      getServiceVersionChain({ key: service }),
      `svc_${servicePath}`,
    ],
    [
      reservations,
      'SERVICE_VERSION_ARCHIVE',
      getServiceVersionArchive({ key: { ...service, firstServiceIndex: 8 } }),
      `sva_${servicePath}/8`,
    ],
    [
      reservations,
      'SERVICE_ACTOR_VERSION_REPO',
      getServiceActorVersionRepo({
        key: {
          ...service,
          actorName: 'operator',
          actorVersion: actor.actorVersion,
          identity: actor.projection,
        },
      }),
      `savr_${operatorPath}`,
    ],
    [
      reservations,
      'SERVICE_ACTOR_VERSION_CHAIN',
      getServiceActorVersionChain({ key: operator }),
      `savc_${operatorPath}`,
    ],
    [
      reservations,
      'SERVICE_ACTOR_VERSION_ARCHIVE',
      getServiceActorVersionArchive({
        key: { ...operator, firstServiceIndex: 9 },
      }),
      `sava_${operatorPath}/9`,
    ],
  ] as const)(
    'preflights %s %s through the pinned release',
    ([release, namespace, lookup, name]) =>
      Effect.gen(function* () {
        const repo = yield* lookup;
        // The release Worker alone owns this namespace.
        const refusal = {
          result: { _tag: 'Failure', failure: { code: 'db-schema-mismatch' } },
          telemetry: emptyTelemetryBatch(),
        };
        const dispose = vi.fn();
        const preflightStorage = vi.fn(async () => ({
          ...refusal,
          [Symbol.dispose]: dispose,
        }));
        const getByName = vi.fn(() => ({ preflightStorage }));
        Object.assign(env, {
          ZEROSPIN_OWNER_RELEASE: release,
          [namespace]: { getByName },
        });
        const reply = yield* Effect.promise(() => repo.preflightStorage());
        expect(reply).toEqual(refusal);
        expect(getByName).toHaveBeenCalledExactlyOnceWith(name);
        expect(preflightStorage).toHaveBeenCalledExactlyOnceWith();
        expect(dispose).toHaveBeenCalledTimes(1);
      }),
  );

  it.effect.each([
    [
      account,
      'AGGREGATE_VERSION_REPO',
      getAggregateVersionRepo({ key: { ...aggregate, systemId: 'sys_other' } }),
    ],
    [
      reservations,
      'SERVICE_VERSION_REPO',
      getServiceVersionRepo({ key: { ...service, systemId: 'sys_other' } }),
    ],
  ] as const)(
    'refuses a foreign System for %s %s before lookup',
    ([release, namespace, lookup]) =>
      Effect.gen(function* () {
        const repo = yield* lookup;
        const getByName = vi.fn();
        Object.assign(env, {
          ZEROSPIN_OWNER_RELEASE: release,
          [namespace]: { getByName },
        });
        yield* Effect.promise(() =>
          expect(repo.preflightStorage()).rejects.toThrow(
            'must belong to this System and owner release',
          ),
        );
        expect(getByName).not.toHaveBeenCalled();
      }),
  );
});
