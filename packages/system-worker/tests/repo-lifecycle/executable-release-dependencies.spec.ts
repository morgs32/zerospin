import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { hashSystemSpec } from '@zerospin/core/system/hashSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { preflightAcceptedSystemSpec } from '../../src/SystemRepo/preflightAcceptedSystemSpec.ts';
import { registerSystemSpec } from '../../src/SystemRepo/registerSystemSpec/registerSystemSpec.ts';
import {
  isReleaseRetired,
  markReleaseRetired,
} from '../../src/SystemRepo/retireRelease/retiredRelease.ts';
import { retireRelease } from '../../src/SystemRepo/retireRelease/retireRelease.ts';
import {
  PENDING_OWNER_INITIALIZATION,
  systemRepoDbConfig,
} from '../../src/SystemRepo/systemRepoDbConfig.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const user = { aggregateName: 'user', aggregateVersion: 1 };
const site = { aggregateName: 'site', aggregateVersion: 1 };
const grant = { ...user, methods: ['findUsername'] } as const;
function aggregate(name: string) {
  return {
    modelVersions: {},
    actorVersions: {},
    agentVersions: {},
    contractVersions: {},
    releases: {
      1: {
        name,
        version: 1,
        models: {},
        actors: {},
        contracts: {},
        trustedContracts: {},
        external: {},
        apiMethods: ['findUsername'],
        aggregateApiGrants: [grant],
      },
    },
  };
}

function snapshot(aggregates: ISystemSpec['aggregates']) {
  const body = {
    systemName: 'directory',
    services: {},
    aggregates,
    aggregateAgents: {},
    serviceAgents: {},
  };
  return { ...body, hash: hashSystemSpec(body) };
}
const incumbent = snapshot({ user: aggregate('user') });
const candidate = snapshot({
  ...incumbent.aggregates,
  site: aggregate('site'),
});
const retiredDependency = {
  code: 'owner-release-retired',
  extra: {
    status: 'dependency',
    source: site,
    binding: 'read',
    release: user,
    method: 'findUsername',
  },
};

async function catalog() {
  const db = await Effect.runPromise(
    makeProvisionedInMemorySqljsDb({ dbConfig: systemRepoDbConfig }),
  );
  const entries = new Map<string, string>();
  const kv: SyncKvStorage = {
    get(key) {
      const encoded = entries.get(key);
      return encoded === undefined ? undefined : JSON.parse(encoded);
    },
    put: (key, value) => {
      entries.set(key, JSON.stringify(value));
    },
    delete: key => entries.delete(key),
    *list<T>({ prefix = '' }: SyncKvListOptions = {}): Generator<[string, T]> {
      for (const [key, value] of entries) {
        if (key.startsWith(prefix)) yield [key, JSON.parse(value)];
      }
    },
  };
  return {
    db,
    kv,
    storage: {
      kv,
      transactionSync: <T>(commit: () => T) =>
        db.transaction(() => ({ value: commit() })).value,
    },
    register: (spec: ISystemSpec, scheduleRecovery = () => Effect.void) =>
      registerSystemSpec({
        db,
        kv,
        systemId: 'system',
        spec,
        ownerReleases: [],
        commitWithRecovery: effect =>
          scheduleRecovery().pipe(Effect.andThen(effect)),
      }),
    preflight: (candidate: ISystemSpec) =>
      preflightAcceptedSystemSpec({
        db,
        kv,
        candidate: () => candidate,
        hasAggregateBranchStorage: true,
        hasServiceBranchStorage: true,
      }),
  };
}

it('rejects a new caller when retirement commits during recovery scheduling', async () => {
  const { db, kv, storage, register, preflight } = await catalog();
  await Effect.runPromise(register(incumbent));
  kv.delete(PENDING_OWNER_INITIALIZATION);
  await Effect.runPromise(preflight(candidate));
  const scheduling = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const acceptance = Effect.runPromise(
    Effect.flip(
      register(candidate, () =>
        Effect.promise(() => {
          scheduling.resolve();
          return resume.promise;
        }),
      ),
    ),
  );
  try {
    await scheduling.promise;
    // User's own grant to user@1.findUsername drains with the release.
    expect(
      await Effect.runPromise(
        retireRelease({
          db,
          storage,
          release: user,
          commitWithRecovery: effect => effect,
        }),
      ),
    ).toEqual({
      status: 'retired',
      release: user,
    });
  } finally {
    resume.resolve();
  }
  expect(await acceptance).toMatchObject(retiredDependency);
  const { acceptedSystemSpecs, currentSystemSpec } = systemRepoDbConfig.schema;
  expect(
    db
      .select({ hash: acceptedSystemSpecs.hash })
      .from(acceptedSystemSpecs)
      .all(),
  ).toEqual([{ hash: incumbent.hash }]);
  expect(db.select().from(currentSystemSpec).get()?.currentSystemSpecHash).toBe(
    incumbent.hash,
  );
  expect(kv.get(PENDING_OWNER_INITIALIZATION)).toBeUndefined();
});

it('checks an already retained hash before selecting it again', async () => {
  const { db, kv, preflight, register } = await catalog();
  await Effect.runPromise(register(candidate));
  await Effect.runPromise(register(incumbent));
  // Exercise retained-hash acceptance against a catalog carrying the retired marker.
  markReleaseRetired(kv, user);
  expect(
    await Effect.runPromise(Effect.flip(preflight(candidate))),
  ).toMatchObject(retiredDependency);
  expect(
    await Effect.runPromise(Effect.flip(register(candidate))),
  ).toMatchObject(retiredDependency);
  expect(
    db.select().from(systemRepoDbConfig.schema.currentSystemSpec).get()
      ?.currentSystemSpecHash,
  ).toBe(incumbent.hash);
});

it('reports a corrupt accepted snapshot before marking its release retired', async () => {
  const { db, kv, storage, register } = await catalog();
  await Effect.runPromise(register(incumbent));
  db.update(systemRepoDbConfig.schema.acceptedSystemSpecs)
    .set({ hash: '0'.repeat(64) })
    .run();
  expect(
    await Effect.runPromise(
      Effect.flip(
        retireRelease({
          db,
          storage,
          release: user,
          commitWithRecovery: effect => effect,
        }),
      ),
    ),
  ).toMatchObject({ code: 'system-spec-invalid' });
  expect(isReleaseRetired(kv, user)).toBe(false);
});
