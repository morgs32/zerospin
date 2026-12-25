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
    expect(inherited.aggregateApis?.directory).toBe(organizationV1);
    const local = upgradeActor({
      from: inherited,
      version: 3,
      authorize: ({ aggregateApis }) => {
        assert<Equals<keyof typeof aggregateApis, never>>();
        return Effect.void;
      },
    });
    expect(local.aggregateApis).toBeUndefined();
    assert<Equals<keyof NonNullable<typeof local.aggregateApis>, never>>();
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
      decoded.aggregates.mailbox!.actorVersions.web![1]!.authorize,
    ).toEqual({
      aggregateApis: {
        directory: { aggregateName: 'organization', aggregateVersion: 1 },
      },
    });
  });

  const required =
    'mailbox@1.web.authorize.directory requires the exact organization@1 release with a declared API';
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
        invalid.aggregates.mailbox!.actorVersions.web![1]!.authorize!
          .aggregateApis.directory!;
      Object.assign(pin, changed);
      expect(() => decode(invalid)).toThrow(
        `mailbox.web.authorize.directory requires the API of ${pin.aggregateName}@${pin.aggregateVersion}`,
      );
    },
  );

  it('keeps the provider pin on the original release when its Actor is removed', () => {
    const withdrawn = upgradeAggregate({
      version: 2,
      branchFrom: mailboxV1,
      actors: {
        web: upgradeActor({
          from: mailboxV1.actors.web,
          deprecated: { contracts: mailboxV1.actors.web.contracts },
          session: null,
        }),
      },
    });
    const next = upgradeAggregate({
      version: 3,
      branchFrom: withdrawn,
      actors: { web: null },
    });
    const upgraded = makeSystem({
      name: 'inbox',
      aggregates: {
        organization,
        mailbox: { releases: { 1: mailboxV1, 2: withdrawn, 3: next } },
      },
    });
    const definition = decode(makeSystemSpec({ system: upgraded })).aggregates
      .mailbox!;
    expect(definition.releases[3]?.actors).not.toHaveProperty('web');
    expect(definition.actorVersions.web![1]?.authorize).toEqual(
      spec.aggregates.mailbox!.actorVersions.web![1]?.authorize,
    );
  });
});
