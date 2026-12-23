import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

export const binding = {
  aggregateName: 'mailbox',
  aggregateVersion: 1,
  actorName: 'web',
  actorVersion: 1,
  sessionName: 'inbox',
} as const;

export function makeInbox() {
  const state = { executions: 0, access: Effect.succeed(true) };
  const action = {
    version: 1,
    payload: {},
    result: Schema.Number,
    program: () => Effect.sync(() => ++state.executions),
  } as const;
  const append = makeAggregateContractRelease(
    defineAggregateContract('append'),
    action,
  );
  const archive = makeAggregateContractRelease(
    defineAggregateContract('archive'),
    action,
  );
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
            if (userId === 'offline') {
              return Effect.fail({ code: 'session-access-revoked' });
            }
            return userId === 'bob' ? state.access : Effect.succeed(false);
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
      contracts: { append },
      sessionAccess: {
        aggregateApis: { directory: organizationV1 },
        check: Effect.fn(function* (props) {
          const { aggregateId, userId, aggregateApis } = props;
          const api = aggregateApis.directory('team');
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

  const mailboxV1 = makeAggregateRelease(
    { name: 'mailbox' },
    { version: 1, actors: { web: webV1 }, system: { archive } },
  );
  const aggregates = {
    mailbox: { releases: { 1: mailboxV1 } },
    organization: { releases: { 1: organizationV1 } },
  };
  const system = makeSystem({ name: 'inbox', aggregates });
  const definition = makeAggregateSessionDefinition<typeof system>()({
    systemName: 'inbox',
    ...binding,
    contracts: { append },
    models: {},
  });
  return { system, definition, state, reads };
}
