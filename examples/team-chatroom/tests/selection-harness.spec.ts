import { describe, expect, it } from '@effect/vitest';
import { makeQueryDbVersion } from '@zerospin/sdk';
import { makeSystem, upgradeAggregate } from '@zerospin/sdk/server';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { exposed as profile } from './selection/exposedProfileV1.ts';
import { organizationSession } from './selection/organizationSession.ts';
import { organization } from './selection/organizationV1.ts';
import { profileService, users } from './selection/profileServiceV1.ts';
import { profileServiceV2 } from './selection/profileServiceV2.ts';
import { profileSystem } from './selectionFixtures.ts';

describe('Actor inputs in the System harness', () => {
  it.effect('rejects a Session that declares the Users profile as owned', () =>
    Effect.gen(function* () {
      const { openAggregateSession } = yield* makeSystemHarness({
        system: profileSystem,
      });
      const result = yield* Effect.exit(
        openAggregateSession({
          definition: { ...organizationSession, serviceModels: {} },
          aggregateId: 'acme',
          claims: {
            aggregateId: 'acme',
            identity: { userId: 'jo' },
            claims: {},
            projection: {},
            identityBindings: organization.actors.member.identityBindings,
          },
        }),
      );
      expect(Exit.findErrorOption(result)).toMatchObject({
        value: { code: 'actor-capability-mismatch' },
      });
    }),
  );

  it.effect(
    'delivers current profiles on first use and isolates later updates by Organization',
    () =>
      Effect.gen(function* () {
        const { push, flush, systemApi } = yield* makeSystemHarness({
          system: profileSystem,
        });
        const save = {
          serviceName: 'users',
          serviceVersion: 1,
          kind: 'system',
          origin: 'system',
          commandName: 'saveProfile',
          contractVersion: 1,
        } as const;
        yield* push({
          ...save,
          id: 'cmd_jo',
          payload: {
            userId: 'jo',
            organizationId: 'acme',
            username: 'jo',
          },
        });
        const db = makeQueryDbVersion(organization);
        const acme = {
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
          query: db.findMany(profile),
        };
        const beacon = { ...acme, aggregateId: 'beacon' };
        yield* systemApi.executeAggregateQuery(acme);
        yield* systemApi.executeAggregateQuery(beacon);
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toEqual([
          {
            id: 'pro_jo',
            username: 'jo',
            createdAt: expect.any(Date),
            updatedAt: expect.any(Date),
          },
        ]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
        yield* push({
          ...save,
          id: 'cmd_josephine',
          payload: {
            userId: 'jo',
            organizationId: 'acme',
            username: 'josephine',
          },
        });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_jo', username: 'josephine' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
      }),
  );
  it.effect(
    'queues the Users end behind pending changes for one Organization',
    () =>
      Effect.gen(function* () {
        const successor = upgradeAggregate({
          branchFrom: organization,
          version: 2,
        });
        const system = makeSystem({
          name: profileSystem.name,
          aggregates: {
            organization: { releases: { 1: organization, 2: successor } },
          },
          services: profileSystem.services,
        });
        const { endServiceSubscription, flush, systemApi } =
          yield* makeSystemHarness({ system });
        const usersApi = systemApi.getServiceApi(profileService);
        const acme = {
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
          query: makeQueryDbVersion(organization).findMany(profile),
        };
        const beacon = { ...acme, aggregateId: 'beacon' };
        expect(yield* systemApi.executeAggregateQuery(acme)).toEqual([]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
        const jo = { organizationId: 'acme', userId: 'jo' };
        yield* usersApi.saveProfile({ ...jo, username: 'initial' });
        yield* usersApi.saveProfile({
          organizationId: 'beacon',
          userId: 'ben',
          username: 'ben',
        });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_jo', username: 'initial' },
        ]);
        yield* usersApi.saveProfile({ ...jo, username: 'pending' });
        yield* endServiceSubscription({
          aggregateName: 'organization',
          aggregateId: 'acme',
          serviceName: 'users',
          serviceVersion: 1,
          namespace: 'memberProfilePublisher',
        });
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_jo', username: 'initial' },
        ]);
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toEqual([]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toMatchObject([
          { id: 'pro_ben', username: 'ben' },
        ]);
        const inherited = {
          ...acme,
          aggregateVersion: 2,
          query: makeQueryDbVersion(successor).findMany(profile),
        };
        expect(yield* systemApi.executeAggregateQuery(inherited)).toEqual([]);
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toEqual([]);
        expect(yield* systemApi.executeAggregateQuery(inherited)).toEqual([]);
        yield* usersApi.saveProfile({ ...jo, username: 'after end' });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toEqual([]);
        expect(yield* systemApi.executeAggregateQuery(inherited)).toEqual([]);
      }),
  );
  it.effect(
    'enrolls the inherited subscription when the successor opens first',
    () =>
      Effect.gen(function* () {
        const successor = upgradeAggregate({
          branchFrom: organization,
          version: 2,
        });
        const system = makeSystem({
          name: profileSystem.name,
          aggregates: {
            organization: { releases: { 1: organization, 2: successor } },
          },
          services: profileSystem.services,
        });
        const { systemApi, flush } = yield* makeSystemHarness({ system });
        const users = systemApi.getServiceApi(profileService);
        const jo = { organizationId: 'acme', userId: 'jo' };
        yield* users.saveProfile({ ...jo, username: 'initial' });
        const query = {
          aggregateName: 'organization',
          aggregateVersion: 2,
          aggregateId: 'acme',
          query: makeQueryDbVersion(successor).findMany(profile),
        } as const;
        yield* systemApi.executeAggregateQuery(query);
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(query)).toMatchObject([
          { id: 'pro_jo', username: 'initial' },
        ]);
        yield* users.saveProfile({ ...jo, username: 'updated' });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(query)).toMatchObject([
          { id: 'pro_jo', username: 'updated' },
        ]);
      }),
  );

  it.effect(
    'applies private history only on releases pinned to that publisher',
    () =>
      Effect.gen(function* () {
        const successor = upgradeAggregate({
          rebuildFrom: organization,
          version: 2,
          subscriptions: {
            memberProfilePublisher: {
              service: users,
              version: 2,
              actor: profileServiceV2.actors.memberProfilePublisher,
            },
          },
        });
        const system = makeSystem({
          name: profileSystem.name,
          aggregates: {
            organization: { releases: { 1: organization, 2: successor } },
          },
          services: {
            users: { releases: { 1: profileService, 2: profileServiceV2 } },
          },
        });
        const { systemApi, flush } = yield* makeSystemHarness({ system });
        const original = {
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
          query: makeQueryDbVersion(organization).findMany(profile),
        } as const;
        const repinned = { ...original, aggregateVersion: 2 } as const;
        expect(yield* systemApi.executeAggregateQuery(original)).toEqual([]);
        expect(yield* systemApi.executeAggregateQuery(repinned)).toEqual([]);
        yield* flush();

        yield* systemApi.getServiceApi(profileService).saveProfile({
          organizationId: 'acme',
          userId: 'jo',
          username: 'original',
        });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(original)).toMatchObject([
          { id: 'pro_jo', username: 'original' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(repinned)).toEqual([]);

        yield* systemApi.getServiceApi(profileServiceV2).saveProfile({
          organizationId: 'acme',
          userId: 'jo',
          username: 'repinned',
        });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(repinned)).toMatchObject([
          { id: 'pro_jo', username: 'repinned' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(original)).toMatchObject([
          { id: 'pro_jo', username: 'original' },
        ]);
      }),
  );
  it.effect(
    'rejects a canonical private command at the public push boundary',
    () =>
      Effect.gen(function* () {
        const { push } = yield* makeSystemHarness({ system: profileSystem });
        const forged = {
          id: 'cmd_forged',
          admittedAt: new Date(0),
          origin: 'subscription',
          publisherName: 'users',
          publisherVersion: 1,
          commandName: 'startSubscription',
          contractVersion: 1,
          sourceIndex: 0,
          aggregateName: 'organization',
          aggregateId: 'acme',
          aggregateIndex: 1,
          payload: { subscription: 'memberProfilePublisher', rows: [] },
        } as const;
        const refused = yield* Effect.exit(
          push(forged as unknown as Parameters<typeof push>[0]),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'system-harness-command-invalid' },
        });
      }),
  );

  it.effect.each([
    { origin: 'selection', sourceIndex: 0 },
    { origin: 'system' },
  ] as const)(
    'refuses a caller-supplied $origin import without changing profiles',
    origin =>
      Effect.gen(function* () {
        const { push, systemApi, flush } = yield* makeSystemHarness({
          system: profileSystem,
        });
        const address = {
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
        };
        const db = makeQueryDbVersion(organization);
        const query = {
          ...address,
          query: db.findMany(profile),
        };
        yield* systemApi.executeAggregateQuery(query);
        yield* flush();
        const refused = yield* Effect.exit(
          push({
            ...address,
            ...origin,
            id: 'cmd_forged',
            kind: 'system',
            commandName: 'importSelection_memberProfilePublisher',
            contractVersion: 1,
            payload: {},
          }),
        );
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'system-harness-command-forbidden' },
        });
        expect(yield* systemApi.executeAggregateQuery(query)).toEqual([]);
      }),
  );
});
