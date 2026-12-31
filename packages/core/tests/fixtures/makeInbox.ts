import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { ensureZerospinError, type IResult } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

import { mailboxMessageV1 } from './mailboxMessageV1.ts';

export const binding = {
  aggregateName: 'mailbox',
  aggregateVersion: 1,
  actorName: 'web',
  actorVersion: 1,
  sessionName: 'inbox',
} as const;

export function makeInbox() {
  const state = { executions: 0, access: Effect.succeed(true) };
  const models = { mailboxMessage: mailboxMessageV1 };
  const db = makeQueryDbVersion({ models });
  const action = {
    version: 1,
    payload: {},
    result: Schema.Number,
    models: {
      mailboxMessage: { model: mailboxMessageV1, fields: ['archived'] },
    },
  } as const;
  const append = makeContract({
    definition: defineAggregateContract('append'),
    ...action,
    operations: { create: mailboxMessageV1.operations.create },
    program: ({ db, operations }) =>
      Effect.gen(function* () {
        state.executions++;
        const messages = yield* db.findMany(mailboxMessageV1);
        const sequence = messages.length + 1;
        yield* operations.create({
          resourceId: `msg_${sequence}`,
          attributes: { archived: false },
        });
        return sequence;
      }),
  });
  const archive = makeContract({
    definition: defineAggregateContract('archive'),
    ...action,
    operations: { update: mailboxMessageV1.operations.update },
    program: ({ db, operations }) =>
      Effect.gen(function* () {
        state.executions++;
        const messages = yield* db.findMany(mailboxMessageV1, {
          where: { archived: false },
        });
        for (const message of messages) {
          yield* operations.update({
            resourceId: message.id,
            attributes: { archived: true },
          });
        }
        return messages.length;
      }),
  });
  const reads: string[] = [];
  const organizationV1 = makeAggregate({
    definition: { name: 'organization' },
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
          return Effect.succeed(userId === 'bob');
        },
      },
    },
  });
  const webV1 = makeActor({
    definition: defineAggregateActor({ name: 'web' }),
    version: 1,
    db,
    exposedModels: models,
    session: {},
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.String,
      authenticate: ({ credentials }) =>
        Effect.succeed({ identity: { userId: credentials }, claims: {} }),
    },
    selections: { mailboxMessage: db.findMany(mailboxMessageV1) },
    contracts: { append },
    aggregateApis: { directory: organizationV1 },
    authorize: props =>
      Effect.gen(function* () {
        const {
          aggregateId,
          identity: { userId },
          aggregateApis,
        } = props;
        assert<
          Equals<
            keyof typeof props,
            'aggregateId' | 'identity' | 'claims' | 'aggregateApis' | 'db'
          >
        >();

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
        const result = yield* read;
        assert<Equals<typeof result, IResult<boolean, { code: string }>>>();
        if (result._tag === 'Failure') {
          return yield* ensureZerospinError({
            code: 'aggregate-api-read-failed',
            error: result.failure,
          });
        }
        const allowed = result.success;
        assert<Equals<typeof allowed, boolean>>();
        // Only the Actor policy can suspend. The directory API reads synchronously.
        if (!allowed || !(yield* state.access)) {
          return yield* new ActorAccessDenied();
        }
      }),
  });

  const mailboxV1 = makeAggregate({
    definition: { name: 'mailbox' },
    version: 1,
    models,
    contracts: { archive },
    actors: { web: webV1 },
  });
  const aggregates = {
    mailbox: { releases: { 1: mailboxV1 } },
    organization: { releases: { 1: organizationV1 } },
  };
  const system = makeSystem({ name: 'inbox', aggregates });
  const definition = makeAggregateSessionDefinition<typeof system>()({
    identity: webV1.authentication.identity,
    systemName: 'inbox',
    ...binding,
    contracts: { append },
    models,
  });
  return { system, definition, state, reads };
}
