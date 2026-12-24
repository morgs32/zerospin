import { describe, expect, it } from '@effect/vitest';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { modelId } from '@zerospin/core/models/modelId';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import {
  makeShapeCodecs,
  primitives,
  type IInferDecodedRow,
} from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

describe('makeIdentity', () => {
  const chat = makeIdentity({ userId: primitives.text() });
  const renamed = { chatUserId: chat.userId };
  const send = makeAggregateContractRelease(defineAggregateContract('send'), {
    version: 2,
    payload: { sender: chat.userId, body: primitives.text() },
    result: Schema.String,
    program: ({ payload }) => Effect.succeed(payload.sender),
  });
  const member = makeAggregateActorRelease(
    { name: 'member' },
    {
      version: 2,
      authentication: {
        identity: renamed,
        credentialsSchema: Schema.String,
        authenticate: ({ credentials }) =>
          Effect.succeed({
            identity: { chatUserId: credentials },
            claims: {},
          }),
      },
      authorize: ({ identity }) => {
        assert<Equals<typeof identity.chatUserId, string>>();
        return Effect.void;
      },
      db: makeQueryDbVersion({ models: {} }),
      exposedModels: {},
      selections: {},
      contracts: { send },
    },
  );

  it('keeps references through spread and preserves model ID validation', () => {
    const model = { name: 'organization', abbreviation: 'org' } as const;
    const moderator = makeIdentity({
      ...chat,
      organization: modelId({ model }),
    });
    assert<
      Equals<
        IInferDecodedRow<typeof moderator>['organization'],
        `org_${string}`
      >
    >();
    expect(moderator.userId).toBe(chat.userId);
    expect(send.payload.sender).toBe(chat.userId);
    const inherited = updateAggregateActorRelease(member, { version: 3 });
    expect(inherited.identityBindings?.send?.identityBindings).toEqual({
      sender: 'chatUserId',
    });
    expect(makeIdentity(moderator).organization).toBe(moderator.organization);
    const text = primitives.text();
    const fields = makeIdentity({ first: text, second: text });
    expect(fields.first).not.toBe(fields.second);
    expect(
      Schema.is(makeShapeCodecs(moderator).decodedSchema)({
        userId: 'alice',
        organization: 'wrong_id',
      }),
    ).toBe(false);
  });

  it('compiles a renamed source into both portable inventories and checks the grant version', () => {
    const team = makeAggregateRelease(
      { name: 'team' },
      {
        version: 2,
        actors: { member },
        system: { send },
      },
    );
    const system = makeSystem({
      name: 'chat',
      aggregates: { team: { releases: { 2: team } } },
    });
    const spec = makeSystemSpec({ system });
    const release = makeReleaseSpec(team);
    const projected = Schema.decodeUnknownSync(SystemSpecSchema)(
      JSON.parse(JSON.stringify(spec)),
    );
    const local = Schema.decodeUnknownSync(ReleaseSpecSchema)(
      JSON.parse(JSON.stringify(release)),
    );
    const actor = projected.aggregates.team?.actorVersions.member?.[2];
    expect(actor?.identityBindings).toEqual({
      send: {
        contractVersion: 2,
        identityBindings: { sender: 'chatUserId' },
      },
    });
    expect(actor?.authentication.identity?.chatUserId?.kind).toBe('text');
    expect(local.actors.member).toEqual(actor);
    expect(local.contracts.send?.[2]?.protectedKeys).toEqual(['sender']);
    const invalid = JSON.parse(JSON.stringify(release));
    invalid.actors.member.identityBindings.send.contractVersion = 3;
    expect(Schema.is(ReleaseSpecSchema)(invalid)).toBe(false);
    const incompatible = JSON.parse(JSON.stringify(spec));
    incompatible.aggregates.team.actorVersions.member[2].authentication.identity.chatUserId.kind =
      'integer';
    expect(Schema.is(SystemSpecSchema)(incompatible)).toBe(false);
  });

  it.each([
    {
      reason: 'shadowed',
      identity: makeIdentity({ ...renamed, chatUserId: primitives.text() }),
    },
    { reason: 'duplicate', identity: { ...renamed, alias: chat.userId } },
  ])(
    'rejects an inherited grant with a $reason identity reference',
    ({ identity }) => {
      const replaced = updateAggregateActorRelease(member, {
        version: 3,
        authentication: {
          identity,
          credentialsSchema: Schema.String,
          authenticate: () => Effect.die('unused'),
        },
        authorize: () => Effect.void,
      });
      const team = makeAggregateRelease(
        { name: 'team' },
        { version: 3, actors: { member: replaced } },
      );
      expect(() =>
        makeSystem({
          name: 'chat',
          aggregates: { team: { releases: { 3: team } } },
        }),
      ).toThrow('requires exactly one identity source');
    },
  );

  it('keeps protected input off Actors without identities and Service contracts', () => {
    const guest = makeAggregateActorRelease(
      { name: 'guest' },
      {
        version: 1,
        db: member.db,
        selections: {},
        exposedModels: {},
        contracts: { send },
        authentication: {
          credentialsSchema: Schema.String,
          authenticate: () => Effect.die('unused'),
        },
      },
    );
    const team = makeAggregateRelease(
      { name: 'team' },
      { version: 2, actors: { guest } },
    );
    expect(() =>
      makeSystem({
        name: 'chat',
        aggregates: { team: { releases: { 2: team } } },
      }),
    ).toThrow('requires an authenticated identity');
    expect(() =>
      makeServiceContractRelease(defineServiceContract('send'), {
        version: 2,
        payload: { sender: chat.userId },
      }),
    ).toThrow('Identity fields require an Aggregate contract');
  });

  it('binds a selection to a declared role and refuses an ambiguous source', () => {
    const db = makeQueryDbVersion({ models: { receipt: receiptV1 } });
    const policy = {
      version: 1,
      db,
      exposedModels: db.models,
      contracts: {},
      selections: {
        receipt: db.findMany(receiptV1, {
          where: { recipient: { eq: sql.placeholder('role') } },
        }),
      },
    };
    const authentication = {
      identity: chat,
      credentialsSchema: Schema.String,
      claimsSchema: Schema.Struct({ role: Schema.String }),
      authenticate: () => Effect.die('unused'),
    };
    const actor = makeAggregateActorRelease(
      { name: 'viewer' },
      {
        ...policy,
        authentication,
      },
    );
    expect(
      actor.capturedSelections.receipt.bind({ role: 'reviewer' }).params,
    ).toContain('reviewer');
    expect(() =>
      makeAggregateActorRelease(
        { name: 'other' },
        {
          ...policy,
          authentication: {
            ...authentication,
            identity: makeIdentity({ ...chat, role: primitives.text() }),
          },
        },
      ),
    ).toThrow('selection identity field role');
  });

  it.effect(
    'passes the renamed sender into the harness without allowing overrides',
    () =>
      Effect.gen(function* () {
        const team = makeAggregateRelease(
          { name: 'team' },
          { version: 2, actors: { member } },
        );
        const system = makeSystem({
          name: 'chat',
          aggregates: { team: { releases: { 2: team } } },
        });
        const definition = makeAggregateSessionDefinition<typeof system>()({
          systemName: 'chat',
          aggregateName: 'team',
          aggregateVersion: 2,
          actorName: 'member',
          actorVersion: 2,
          sessionName: 'team',
          models: {},
          contracts: { send },
        });
        const harness = yield* makeSystemHarness({ system });
        const session = yield* harness.openAggregateSession({
          definition,
          aggregateId: 'red',
          claims: {
            aggregateId: 'red',
            identity: { chatUserId: 'alice' },
            claims: {},
            projection: {},
            identityBindings: {
              send: {
                contractVersion: 2,
                identityBindings: { sender: 'chatUserId' },
              },
            },
          },
        });
        const refusal = yield* Effect.flip(
          executeAggregateSessionCommand({
            session,
            contractName: 'send',
            // @ts-expect-error The verified sender is never a caller input.
            payload: { body: 'hello', sender: 'alice' },
          }),
        );
        expect(refusal.code).toBe('session-protected-payload-field');
        const outcome = yield* executeAggregateSessionCommand({
          session,
          contractName: 'send',
          payload: { body: 'hello' },
        });
        expect(outcome.result).toEqual({ _tag: 'Success', success: 'alice' });
      }),
  );

  it.effect('passes declared policy claims to a protected contract guard', () =>
    Effect.gen(function* () {
      const roles: string[] = [];
      const claimsSchema = Schema.Struct({ role: Schema.String });
      const post = makeAggregateContractRelease(
        defineAggregateContract('post'),
        {
          version: 1,
          payload: { author: chat.userId },
          claims: claimsSchema,
          guard: ({ claims }) =>
            Effect.sync(() => {
              roles.push(claims.role);
            }),
          program: () => Effect.void,
        },
      );
      const moderator = makeAggregateActorRelease(
        { name: 'moderator' },
        {
          version: 1,
          authentication: {
            identity: chat,
            credentialsSchema: Schema.String,
            claimsSchema,
            authenticate: ({ credentials }) =>
              Effect.succeed({
                identity: { userId: credentials },
                claims: { role: 'editor' },
              }),
          },
          db: makeQueryDbVersion({ models: {} }),
          exposedModels: {},
          selections: {},
          contracts: { post },
        },
      );
      const board = makeAggregateRelease(
        { name: 'board' },
        { version: 1, actors: { moderator } },
      );
      const system = makeSystem({
        name: 'discussion',
        aggregates: { board: { releases: { 1: board } } },
      });
      const definition = makeAggregateSessionDefinition<typeof system>()({
        systemName: 'discussion',
        aggregateName: 'board',
        aggregateVersion: 1,
        actorName: 'moderator',
        actorVersion: 1,
        sessionName: 'edit',
        models: {},
        contracts: { post },
      });
      const harness = yield* makeSystemHarness({ system });
      const session = yield* harness.openAggregateSession({
        definition,
        aggregateId: 'red',
        claims: {
          aggregateId: 'red',
          identity: { userId: 'alice' },
          claims: { role: 'editor' },
          projection: {},
          identityBindings: {
            post: {
              contractVersion: 1,
              identityBindings: { author: 'userId' },
            },
          },
        },
      });
      yield* executeAggregateSessionCommand({
        session,
        contractName: 'post',
        payload: {},
      });
      expect(roles).toEqual(['editor']);
    }),
  );

  it('rejects raw Actor fields even when the type checker is bypassed', () => {
    expect(() =>
      updateAggregateActorRelease(member, {
        version: 3,
        authentication: {
          // @ts-expect-error Actor identities are references created with makeIdentity.
          identity: { chatUserId: primitives.text() },
          credentialsSchema: Schema.String,
          authenticate: () => Effect.die('unused'),
        },
      }),
    ).toThrow('makeIdentity');
  });

  it.each([
    { reason: 'nullable', field: primitives.text({ nullable: true }) },
    { reason: 'defaulted', field: primitives.text({ defaultValue: 'alice' }) },
  ])('rejects a $reason identity field', ({ field }) => {
    expect(() => makeIdentity({ userId: field })).toThrow('required');
  });
});
