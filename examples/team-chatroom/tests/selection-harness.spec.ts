import { describe, expect, it } from '@effect/vitest';
import { makeQueryDbVersion } from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { exposed as profile } from './selection/exposedProfileV1.ts';
import { organization } from './selection/organizationV1.ts';
import { profileSystem } from './selectionFixtures.ts';

describe('Actor inputs in the System harness', () => {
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
          actorName: 'system',
          actorVersion: 1,
          kind: 'actor',
          origin: 'system',
          commandName: 'saveProfile',
          contractVersion: 1,
        } as const;
        yield* push({
          ...save,
          id: 'cmd_alice',
          payload: {
            userId: 'alice',
            organizationId: 'acme',
            username: 'alice',
          },
        });
        const db = makeQueryDbVersion({ models: organization.models });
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
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_alice', username: 'alice' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
        yield* push({
          ...save,
          id: 'cmd_amber',
          payload: {
            userId: 'alice',
            organizationId: 'acme',
            username: 'amber',
          },
        });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_alice', username: 'amber' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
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
        const db = makeQueryDbVersion({ models: organization.models });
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
            kind: 'actor',
            actorName: 'system',
            actorVersion: 1,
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
