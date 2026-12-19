import { expect, it } from '@effect/vitest';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { assert, type Equals } from 'tsafe';

const reads: string[] = [];
const organizationV1 = makeAggregateRelease(
  { name: 'organization' },
  {
    version: 1,
    actors: {},
    api: {
      canAccessMailbox: {
        input: Schema.Struct({
          mailboxId: Schema.String,
          userId: Schema.String,
        }),
        execute: (_db, { mailboxId, userId }) => {
          reads.push(mailboxId, userId);
          if (userId === 'offline') return Effect.fail('unreachable');
          return Effect.succeed(userId === 'bob');
        },
      },
    },
  },
);
const webV1 = makeAggregateActorRelease(
  { name: 'web' },
  {
    version: 1,
    db: makeQueryDbVersion({ models: {} }),
    exposedModels: {},
    authentication: {
      credentialsSchema: Schema.String,
      authenticate: ({ aggregateId, credentials }) =>
        Effect.succeed({ aggregateId, userId: credentials }),
    },
    selections: {},
    contracts: {},
    sessionAccess: {
      aggregateApis: { directory: organizationV1 },
      check: Effect.fn(function* (props) {
        const {
          aggregateId,
          userId,
          aggregateApis: { directory },
        } = props;
        const api = directory('team');
        assert<Equals<keyof typeof api, 'canAccessMailbox'>>();
        assert<
          Equals<
            Parameters<typeof api.canAccessMailbox>[0],
            { readonly mailboxId: string; readonly userId: string }
          >
        >();
        const read = api.canAccessMailbox({ mailboxId: aggregateId, userId });
        if (userId === 'local') return;
        const allowed = yield* read;
        assert<Equals<typeof allowed, boolean>>();
        if (!allowed) return yield* new SessionAccessDenied();
      }),
    },
  },
);
it('inherits callback bindings only when the Actor keeps its check', () => {
  const inherited = updateAggregateActorRelease(webV1, { version: 2 });
  expect(inherited.sessionAccess?.aggregateApis?.directory).toBe(
    organizationV1,
  );
  const local = updateAggregateActorRelease(inherited, {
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
const mailboxV1 = makeAggregateRelease(
  { name: 'mailbox' },
  {
    version: 1,
    actors: { web: webV1 },
  },
);
const system = makeSystem({
  name: 'inbox',
  aggregates: {
    mailbox: { releases: { 1: mailboxV1 } },
    organization: { releases: { 1: organizationV1 } },
  },
});

it.effect(
  'checks one verified user and executes only yielded provider reads',
  () =>
    Effect.gen(function* () {
      const harness = yield* makeSystemHarness({ system });
      const definition = makeAggregateSessionDefinition<typeof system>()({
        systemName: 'inbox',
        aggregateName: 'mailbox',
        aggregateVersion: 1,
        actorName: 'web',
        actorVersion: 1,
        sessionName: 'inbox',
        contracts: {},
        models: {},
      });
      const aggregateId = 'box';
      yield* harness.openAggregateSession({
        definition,
        aggregateId,
        claims: { aggregateId, userId: 'local' },
      });
      expect(reads).toEqual([]);
      yield* harness.openAggregateSession({
        definition,
        aggregateId,
        claims: { aggregateId, userId: 'bob' },
      });
      const denial = yield* Effect.exit(
        harness.openAggregateSession({
          definition,
          aggregateId,
          claims: { aggregateId, userId: 'carol' },
        }),
      );
      expect(denial).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'session-access-revoked' } },
          ],
        },
      });
      expect(reads).toEqual(['box', 'bob', 'box', 'carol']);
      const outage = yield* Effect.exit(
        harness.openAggregateSession({
          definition,
          aggregateId,
          claims: { aggregateId, userId: 'offline' },
        }),
      );
      expect(outage).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            { _tag: 'Fail', error: { code: 'session-access-unavailable' } },
          ],
        },
      });
    }),
);

it('preserves the Actor callback and alias, and validates exact release pins', () => {
  const spec = makeSystemSpec({ system });
  const decoded = Schema.decodeUnknownSync(SystemSpecSchema)(
    JSON.parse(JSON.stringify(spec)),
  );
  expect(decoded).toEqual(spec);
  const mailbox = decoded.aggregates.mailbox!;
  const actor = mailbox.actorVersions.web![1]!;
  expect(actor.sessionAccess).toEqual({
    aggregateApis: {
      directory: { aggregateName: 'organization', aggregateVersion: 1 },
    },
  });
  const malformed = {
    ...actor,
    sessionAccess: {
      aggregateApis: {
        directory: { aggregateName: 'organization', aggregateVersion: 2 },
      },
    },
  };
  expect(
    Schema.is(SystemSpecSchema)({
      ...spec,
      aggregates: {
        ...spec.aggregates,
        mailbox: { ...mailbox, actorVersions: { web: { 1: malformed } } },
      },
    }),
  ).toBe(false);

  expect(() =>
    makeSystem({
      name: 'inbox',
      aggregates: { mailbox: { releases: { 1: mailboxV1 } } },
    }),
  ).toThrow(/exact organization@1/);
  const substitute = makeAggregateRelease(
    { name: 'organization' },
    {
      version: 1,
      actors: {},
      api: organizationV1.api,
    },
  );
  expect(() =>
    makeSystem({
      name: 'inbox',
      aggregates: {
        mailbox: { releases: { 1: mailboxV1 } },
        organization: { releases: { 1: substitute } },
      },
    }),
  ).toThrow(/exact organization@1/);
});

it('requires a protected Actor in every registered release', () => {
  const mailboxV2 = makeAggregateRelease(
    { name: 'mailbox' },
    {
      version: 2,
      branchFrom: mailboxV1,
      actors: {},
    },
  );
  expect(() =>
    makeSystem({
      name: 'inbox',
      aggregates: {
        mailbox: { releases: { 1: mailboxV1, 2: mailboxV2 } },
        organization: { releases: { 1: organizationV1 } },
      },
    }),
  ).toThrow(/must declare sessionAccess/);
  const spec = makeSystemSpec({ system });
  const mailbox = spec.aggregates.mailbox!;
  expect(
    Schema.is(SystemSpecSchema)({
      ...spec,
      aggregates: {
        ...spec.aggregates,
        mailbox: {
          ...mailbox,
          releases: {
            ...mailbox.releases,
            2: {
              ...mailbox.releases[1],
              version: 2,
              branchFrom: 1,
              actors: {},
            },
          },
        },
      },
    }),
  ).toBe(false);
});
