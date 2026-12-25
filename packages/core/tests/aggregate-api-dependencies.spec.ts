import { describe, expect, it } from '@effect/vitest';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

import { makeInbox } from './fixtures/makeInbox.ts';
import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

const { system } = makeInbox();
const { mailbox, organization } = system.aggregates;
const mailboxV1 = mailbox.releases[1];
const organizationV1 = organization.releases[1];

describe('Aggregate Actor access', () => {
  it('inherits callback bindings only when the Actor keeps its check', () => {
    const webV1 = mailboxV1.actors.web;
    const inherited = upgradeActor({ from: webV1, version: 2 });
    expect(inherited.sessionAccess?.aggregateApis?.directory).toBe(
      organizationV1,
    );
    const local = upgradeActor({
      from: inherited,
      version: 3,
      sessionAccess: {
        check: ({ aggregateApis }) => {
          assert<Equals<keyof typeof aggregateApis, never>>();
          return Effect.void;
        },
      },
    });
    expect(local.sessionAccess?.aggregateApis).toBeUndefined();
    assert<
      Equals<
        keyof NonNullable<
          NonNullable<typeof local.sessionAccess>['aggregateApis']
        >,
        never
      >
    >();
  });

  const aggregateId = 'box';
  const bob = {
    aggregateId,
    identity: { userId: 'bob' },
    claims: {},
    identityBindings: {},
    projection: {},
  };
  it.effect.each([
    { userId: 'local', expected: [] },
    { userId: 'bob', expected: ['box', 'bob'] },
  ])('executes only yielded API reads for $userId', ({ userId, expected }) =>
    Effect.gen(function* () {
      const { system, definition, reads } = makeInbox();
      const harness = yield* makeSystemHarness({ system });
      const claims = { ...bob, identity: { userId } };
      yield* harness.openAggregateSession({ definition, aggregateId, claims });
      expect(reads).toEqual(expected);
    }),
  );

  const mismatch = 'actor-capability-mismatch';
  it.effect.each([
    { field: 'system', change: { systemName: 'other' } },
    { field: 'Aggregate', change: { aggregateName: 'other' } },
    { field: 'release', change: { aggregateVersion: 2 } },
    { field: 'Actor', change: { actorName: 'other' } },
    { field: 'Actor version', change: { actorVersion: 2 } },
    { field: 'session', change: { sessionName: '' } },
    { field: 'unexposed model', change: { models: { receipt: receiptV1 } } },
    {
      field: 'substituted contract',
      change: {
        contracts: { append: makeInbox().definition.contracts.append },
      },
      code: 'system-harness-command-forbidden',
    },
    { field: 'claim scope', claims: { ...bob, aggregateId: 'other' } },
    {
      field: 'excess claim',
      claims: { ...bob, admin: true },
      code: 'authorization-claims-invalid',
    },
    {
      field: 'denial',
      claims: { ...bob, identity: { userId: 'carol' } },
      code: 'session-access-revoked',
      expected: ['box', 'carol'],
    },
    {
      field: 'spoofed denial',
      claims: { ...bob, identity: { userId: 'offline' } },
      code: 'session-access-unavailable',
      expected: ['box', 'offline'],
    },
  ])('refuses opening for $field', row =>
    Effect.gen(function* () {
      const { system, definition, reads } = makeInbox();
      const harness = yield* makeSystemHarness({ system });
      const { change, claims = bob, code = mismatch, expected = [] } = row;
      const error = yield* Effect.flip(
        harness.openAggregateSession({
          definition: { ...definition, ...change },
          aggregateId,
          claims,
        }),
      );
      expect(error.code).toBe(code);
      expect(reads).toEqual(expected);
    }),
  );
});

describe('Aggregate API pins', () => {
  const spec = makeSystemSpec({ system });
  const decode = Schema.decodeUnknownSync(SystemSpecSchema);

  it('preserves the Actor callback alias through JSON', () => {
    const decoded = decode(JSON.parse(JSON.stringify(spec)));
    expect(decoded).toEqual(spec);
    expect(
      decoded.aggregates.mailbox!.actorVersions.web![1]!.sessionAccess,
    ).toEqual({
      aggregateApis: {
        directory: { aggregateName: 'organization', aggregateVersion: 1 },
      },
    });
  });

  const required =
    'mailbox@1.web.sessionAccess.directory requires the exact organization@1 release with a declared API';
  it('rejects an absent provider', () => {
    expect(() =>
      makeSystem({ name: 'inbox', aggregates: { mailbox } }),
    ).toThrow(required);
  });
  it('rejects a lookalike provider', () => {
    const other = makeAggregate({
      definition: { name: 'organization' },
      version: 1,
      actors: {},
      api: organizationV1.api,
    });
    const organization = { releases: { 1: other } };
    expect(() =>
      makeSystem({
        name: 'inbox',
        aggregates: { mailbox, organization },
      }),
    ).toThrow(required);
  });
  it.each([{ aggregateName: 'other' }, { aggregateVersion: 2 }])(
    'rejects an unresolved portable pin %j',
    changed => {
      const invalid = structuredClone(spec);
      const pin =
        invalid.aggregates.mailbox!.actorVersions.web![1]!.sessionAccess!
          .aggregateApis.directory!;
      Object.assign(pin, changed);
      expect(() => decode(invalid)).toThrow(
        `mailbox.web.sessionAccess.directory requires the API of ${pin.aggregateName}@${pin.aggregateVersion}`,
      );
    },
  );

  const protection =
    'Aggregate mailbox must declare sessionAccess for web in every registered release';
  it('rejects an unprotected successor', () => {
    const next = upgradeAggregate({
      version: 2,
      branchFrom: mailboxV1,
      actors: { web: null },
    });
    expect(() =>
      makeSystem({
        name: 'inbox',
        aggregates: {
          organization,
          mailbox: { releases: { 1: mailboxV1, 2: next } },
        },
      }),
    ).toThrow(protection);
  });

  it('rejects an unprotected successor in portable metadata', () => {
    const invalid = structuredClone(spec);
    const releases = invalid.aggregates.mailbox!.releases;
    Object.assign(releases, {
      2: { ...releases[1], version: 2, branchFrom: 1, actors: {} },
    });
    expect(() => decode(invalid)).toThrow(protection);
  });
});
