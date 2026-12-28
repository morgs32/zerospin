import { describe, expect, it } from '@effect/vitest';
import { makeQueryDbVersion } from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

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
          payload: { organizationId: 'acme', username: 'alice' },
        });
        const db = makeQueryDbVersion({ models: organization.models });
        const acme = {
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
          query: db.findMany(organization.models.profile),
        };
        const beacon = { ...acme, aggregateId: 'beacon' };
        yield* systemApi.executeAggregateQuery(acme);
        yield* systemApi.executeAggregateQuery(beacon);
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_acme', username: 'alice' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
        yield* push({
          ...save,
          id: 'cmd_amber',
          payload: { organizationId: 'acme', username: 'amber' },
        });
        yield* flush();
        expect(yield* systemApi.executeAggregateQuery(acme)).toMatchObject([
          { id: 'pro_acme', username: 'amber' },
        ]);
        expect(yield* systemApi.executeAggregateQuery(beacon)).toEqual([]);
      }),
  );
  it.effect('reserves selection inputs for framework delivery', () =>
    Effect.gen(function* () {
      const { push } = yield* makeSystemHarness({ system: profileSystem });
      const refused = yield* Effect.exit(
        push({
          id: 'cmd_forged',
          kind: 'actor',
          origin: 'selection',
          sourceIndex: 0,
          actorName: 'system',
          actorVersion: 1,
          aggregateName: 'organization',
          aggregateVersion: 1,
          aggregateId: 'acme',
          commandName: 'importSelection_members',
          contractVersion: 1,
          payload: {},
        }),
      );
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'system-harness-command-forbidden' },
      });
    }),
  );
});
