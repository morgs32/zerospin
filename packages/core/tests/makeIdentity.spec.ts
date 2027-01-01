import { describe, expect, it } from '@effect/vitest';
import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { guardAccess } from '@zerospin/core/actor/ActorAccessSchema';
import {
  adaptActorFacts,
  prepareScheduledDownFacts,
  receivingScheduledActorFacts,
  ScheduledDownFactsSchema,
  DownFactsSchema,
  prepareDownFacts,
  receivingActorFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { Unrecorded, UnrecordedFact } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeActorSpec } from '@zerospin/core/declaration/makeActorSpec';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import {
  ActorSpecSchema,
  ReleaseSpecSchema,
} from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { makeLimitedModel } from '@zerospin/core/models/make/makeLimitedModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { modelId } from '@zerospin/core/models/modelId';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { AggregateError } from '@zerospin/error';
import {
  makeShapeCodecs,
  primitives,
  type IInferDecodedRow,
} from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import { Effect, Schema } from 'effect';
import { assert, type Equals } from 'tsafe';

import { messageV1 } from './fixtures/messageV1.ts';
import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

describe('makeIdentity', () => {
  const chat = makeIdentity({ userId: primitives.text() });
  const renamed = { chatUserId: chat.userId };
  const messageModels = { message: messageV1 };
  const messageDb = makeQueryDbVersion({ models: messageModels });
  const messageSelections = { message: messageDb.findMany(messageV1) };
  const send = makeContract({
    definition: defineAggregateContract('send'),
    version: 2,
    payload: { sender: chat.userId, body: primitives.text() },
    result: Schema.String,
    operations: { create: messageV1.operations.create },
    program: ({ payload, operations }) =>
      operations
        .create({
          resourceId: `msg_${payload.sender}`,
          attributes: { author: payload.sender, body: payload.body },
        })
        .pipe(Effect.as(payload.sender)),
  });
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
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
    db: messageDb,
    exposedModels: messageModels,
    session: {},
    selections: messageSelections,
    contracts: { send },
  });

  it('requires at least one identity field', () => {
    expect(() =>
      // @ts-expect-error An empty declaration cannot identify an Actor.
      makeIdentity({}),
    ).toThrow('at least one identity field');
  });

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
    const inherited = upgradeActor({ from: member, version: 3 });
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

  it.effect(
    'preserves a known protected mismatch beside unavailable identity',
    () =>
      Effect.gen(function* () {
        const identity = makeIdentity({
          ...chat,
          organizationId: primitives.text(),
        });
        const amend = makeContract({
          definition: defineAggregateContract('amend'),
          version: 1,
          payload: {
            organizationId: identity.organizationId,
            sender: identity.userId,
          },
        });
        const actor = makeActor({
          definition: defineAggregateActor({ name: 'moderator' }),
          version: 1,
          authentication: {
            identity,
            credentialsSchema: Schema.String,
            authenticate: () => Effect.die('unused'),
          },
          db: messageDb,
          selections: {},
          contracts: { amend },
        });
        const verified = {
          actor,
          contract: amend,
          requireBindings: false,
          claims: { identity: { userId: 'alice', organizationId: Unrecorded } },
        };
        const mismatch = yield* Effect.exit(
          validateIdentityPayload({
            ...verified,
            payload: { organizationId: 'red', sender: 'bob' },
          }),
        );
        expect(mismatch).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [{ error: { code: 'command-payload-identity-mismatch' } }],
          },
        });

        const unavailable = yield* Effect.exit(
          validateIdentityPayload({
            ...verified,
            payload: { organizationId: 'red', sender: 'alice' },
          }),
        );
        expect(unavailable).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ defect: expect.any(UnrecordedFact) }] },
        });
      }),
  );

  const userId = modelId({ model: { name: 'user', abbreviation: 'usr' } });
  const login = {
    identity: makeIdentity({ ...renamed, userId }),
    credentialsSchema: Schema.String,
    authenticate: () => Effect.die('unused'),
  };
  const policy = () => Effect.void;
  const protectedMember = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    version: 1,
    db: member.db,
    selections: messageSelections,
    authentication: login,
    contracts: { send },
    authorize: policy,
    exposedModels: {},
    session: { initialize: { command: send, payload: policy } },
    guards: { send: policy },
  });

  it('inherits authorization, initialization and guards with a model ID identity', () => {
    const next = upgradeActor({ from: protectedMember });
    expect(next.authorize).toBe(policy);
    expect(next.session.initialize?.command).toBe(send);
    expect(next.session.initialize?.payload).toBe(policy);
    expect(next.guards.send).toBe(policy);
    const accepts = Schema.is(next.claimsSchema.fields.identity);
    expect(accepts({ chatUserId: 'alice', userId: 'usr_alice' })).toBe(true);
    expect(accepts({ chatUserId: 'alice', userId: 'org_alice' })).toBe(false);
  });

  const unknownUserId = ({
    chatUserId,
  }: {
    chatUserId: string | typeof Unrecorded;
  }) => ({ chatUserId, userId: Unrecorded }) as const;
  const changedLogin = {
    from: protectedMember,
    authentication: {
      ...login,
      identity: makeIdentity({
        ...renamed,
        userId: modelId({
          model: { name: 'organization', abbreviation: 'org' },
        }),
      }),
    },
    up: { identity: unknownUserId },
    down: { identity: unknownUserId },
  };
  const authorize = () => Effect.void;
  const session = { initialize: { command: send, payload: () => Effect.void } };
  const guards = { send: () => Effect.void };
  it.each([
    {
      inherited: 'authorize',
      // @ts-expect-error The original authorizer expects usr_ IDs.
      upgrade: () => upgradeActor({ ...changedLogin, session, guards }),
    },
    {
      inherited: 'session.initialize',
      // @ts-expect-error The original initializer expects usr_ IDs.
      upgrade: () => upgradeActor({ ...changedLogin, authorize, guards }),
    },
    {
      inherited: 'guards.send',
      // @ts-expect-error The original guard expects usr_ IDs.
      upgrade: () => upgradeActor({ ...changedLogin, authorize, session }),
    },
  ])(
    'rejects a changed model ID prefix for inherited $inherited',
    ({ upgrade }) => {
      expect(upgrade).toThrow(
        'Inherited Actor policy requires its original identity field userId',
      );
    },
  );

  it('accepts the changed model ID after replacing all three policies', () => {
    const next = upgradeActor({ ...changedLogin, authorize, session, guards });
    expect(next.authorize).toBe(authorize);
  });

  it('preserves authored claims checks even when the decoded type is unchanged', () => {
    const claims = Schema.Struct({ role: Schema.String });
    const actor = upgradeActor({
      from: protectedMember,
      authentication: {
        ...login,
        claimsSchema: claims.check(
          Schema.makeFilter(({ role }) => role !== ''),
        ),
      },
    });
    expect(() =>
      upgradeActor({
        from: actor,
        authentication: { ...login, claimsSchema: claims },
      }),
    ).toThrow('Inherited Actor policy requires its original claims checks');
  });

  it('withdraws the active grant and retains its guard and protected identity binding', () => {
    const withdrawn = upgradeActor({
      from: protectedMember,
      contracts: { send: null },
      session: null,
    });
    expect(withdrawn.contracts).toEqual({});
    expect(withdrawn.historicalContracts.send).toBe(send);
    expect(withdrawn.guards.send).toBe(protectedMember.guards.send);
    expect(withdrawn.session).toBeUndefined();
    expect(withdrawn.identityBindings?.send?.identityBindings).toEqual({
      sender: 'chatUserId',
    });
    expect(member.contracts.send).toBe(send);
  });

  it('requires the exact Actor until the release explicitly ends support', () => {
    const admin = makeActor({
      definition: defineAggregateActor({ name: 'admin' }),
      version: 1,
      db: member.db,
      authentication: member.authentication,
      selections: messageSelections,
      contracts: { send },
    });
    const team = makeAggregate({
      definition: { name: 'team' },
      version: 1,
      models: messageModels,
      actors: { member, admin },
    });
    const replacement = makeActor({
      definition: defineAggregateActor({ name: 'member' }),
      version: 2,
      db: member.db,
      authentication: member.authentication,
      selections: messageSelections,
      contracts: { send },
    });
    expect(() =>
      upgradeAggregate({
        branchFrom: team,
        version: 2,
        actors: { member: replacement },
      }),
    ).toThrow('Actor member is required to replay send');
    const withdrawn = upgradeActor({ from: member, contracts: { send: null } });
    const teamV2 = upgradeAggregate({
      branchFrom: team,
      version: 2,
      actors: { member: withdrawn },
    });
    expect(teamV2.actors.admin.contracts.send).toBe(send);
    expect(() =>
      upgradeAggregate({
        branchFrom: teamV2,
        version: 3,
        actors: { member: null },
      }),
    ).toThrow('Actor member is required to replay send');
    expect(() =>
      upgradeAggregate({
        branchFrom: teamV2,
        version: 3,
        actors: { member: null },
        endSupport: ['send'],
      }),
    ).toThrow('Cannot end support for a declared contract send');

    const retired = upgradeAggregate({
      rebuildFrom: teamV2,
      version: 3,
      actors: {
        member: null,
        admin: upgradeActor({
          from: admin,
          contracts: { send: null },
        }),
      },
      endSupport: ['send'],
    });
    expect(retired.actors).not.toHaveProperty('member');
    const spec = Schema.decodeUnknownSync(ReleaseSpecSchema)(
      makeReleaseSpec(retired),
    );
    assert('aggregate' in spec);
    expect(spec.aggregate.contracts).toEqual({});
    expect(spec.aggregate.endSupport).toEqual(['send']);
    expect(spec.contracts.send?.[2]?.protectedKeys).toEqual(['sender']);

    const system = makeSystem({
      name: 'chat',
      aggregates: { team: { releases: { 1: team, 2: teamV2, 3: retired } } },
    });
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    const published = makeSystemSpec({ system });
    expect(decode(published)).toEqual(published);

    const missingActor = structuredClone(published);
    Reflect.deleteProperty(
      missingActor.aggregates.team!.releases[2]!.actors,
      'member',
    );
    expect(() => decode(missingActor)).toThrow(
      'Release must retain Actor member for supported command send',
    );
    const unmarkedEnd = structuredClone(published);
    Reflect.deleteProperty(
      unmarkedEnd.aggregates.team!.releases[3]!,
      'endSupport',
    );
    expect(() => decode(unmarkedEnd)).toThrow(
      'Release must explicitly end support for a predecessor command',
    );
  });

  it('can change a surviving Actor identity after the release ends its protected command', () => {
    const ping = makeContract({
      definition: defineAggregateContract('ping'),
      version: 1,
      payload: {},
      operations: { create: messageV1.operations.create },
      program: ({ operations }) =>
        operations.create({
          resourceId: 'msg_ping',
          attributes: { author: 'monitor', body: 'online' },
        }),
    });
    const sender = upgradeActor({ from: member, contracts: { ping } });
    const team = makeAggregate({
      definition: { name: 'team' },
      version: 1,
      models: messageModels,
      actors: { member: sender },
    });
    const differentIdentity = upgradeActor({
      from: sender,
      contracts: { send: null },
      authentication: {
        identity: makeIdentity({ accountId: primitives.text() }),
        credentialsSchema: Schema.String,
        authenticate: () => Effect.die('unused'),
      },
      authorize: policy,
      up: { identity: ({ chatUserId }) => ({ accountId: chatUserId }) },
      down: { identity: ({ accountId }) => ({ chatUserId: accountId }) },
    });
    const supported = upgradeAggregate({
      branchFrom: team,
      version: 2,
      actors: { member: differentIdentity },
    });
    expect(() =>
      makeSystem({
        name: 'chat',
        aggregates: { team: { releases: { 1: team, 2: supported } } },
      }),
    ).toThrow(
      'Actor member contract send requires protected identity bindings',
    );

    const ended = upgradeAggregate({
      branchFrom: team,
      version: 2,
      actors: { member: differentIdentity },
      endSupport: ['send'],
    });
    const system = makeSystem({
      name: 'chat',
      aggregates: { team: { releases: { 1: team, 2: ended } } },
    });
    const spec = makeSystemSpec({ system });
    expect(Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toEqual(spec);
    expect(spec.aggregates.team?.releases[2]?.contracts).toEqual({ ping: 1 });
  });

  it('compiles a renamed source into both portable inventories and checks the grant version', () => {
    const team = makeAggregate({
      definition: { name: 'team' },
      version: 2,
      contracts: { send },
      models: messageModels,
      actors: { member },
    });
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
    expect(actor?.authentication?.identity?.chatUserId?.kind).toBe('text');
    expect(local.actors.member).toEqual(actor);
    expect(Object.keys(local.actors)).toEqual(['member']);
    assert('aggregate' in local);
    expect(local.aggregate.trustedContracts).toEqual({ send: 2 });
    expect(projected.aggregates.team?.releases[2]?.trustedContracts).toEqual({
      send: 2,
    });
    expect(local.contracts.send?.[2]?.protectedKeys).toEqual(['sender']);
    const wrongReleaseGrant = structuredClone(local);
    Object.assign(wrongReleaseGrant.aggregate.trustedContracts, { send: 1 });
    expect(Schema.is(ReleaseSpecSchema)(wrongReleaseGrant)).toBe(false);
    const wrongSystemGrant = structuredClone(spec);
    Object.assign(
      wrongSystemGrant.aggregates.team!.releases[2]!.trustedContracts,
      {
        send: 1,
      },
    );
    expect(Schema.is(SystemSpecSchema)(wrongSystemGrant)).toBe(false);
    const invalid = JSON.parse(JSON.stringify(release));
    invalid.actors.member.identityBindings.send.contractVersion = 3;
    expect(Schema.is(ReleaseSpecSchema)(invalid)).toBe(false);
    const incomplete = structuredClone(release);
    Reflect.deleteProperty(incomplete.actors, 'member');
    expect(Schema.is(ReleaseSpecSchema)(incomplete)).toBe(false);
    const illegal = structuredClone(release);
    Object.assign(illegal.actors, {
      system: { ...actor, name: 'system' },
    });
    expect(Schema.is(ReleaseSpecSchema)(illegal)).toBe(false);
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
      const replaced = upgradeActor({
        from: member,
        version: 3,
        authentication: {
          identity,
          credentialsSchema: Schema.String,
          authenticate: () => Effect.die('unused'),
        },
        authorize: () => Effect.void,
        up: {
          identity: facts => ({ ...facts, alias: facts.chatUserId }),
        },
      });
      const team = makeAggregate({
        definition: { name: 'team' },
        version: 3,
        models: messageModels,
        actors: { member: replaced },
      });
      expect(() =>
        makeSystem({
          name: 'chat',
          aggregates: { team: { releases: { 3: team } } },
        }),
      ).toThrow('requires exactly one identity source');
    },
  );

  it('requires identity even for read-only Sessions', () => {
    expect(() =>
      makeActor({
        definition: defineAggregateActor({ name: 'guest' }),
        version: 1,
        db: member.db,
        selections: {},
        exposedModels: {},
        session: {},
        // @ts-expect-error A credentials schema cannot stand in for identity.
        authentication: {
          credentialsSchema: Schema.String,
          authenticate: () => Effect.die('unused'),
        },
      }),
    ).toThrow('identity');
  });

  it('reserves system as an Actor name', () => {
    expect(() =>
      makeActor({
        // @ts-expect-error System commands do not have an Actor definition.
        definition: defineServiceActor({ name: 'system' }),
        version: 1,
        db: member.db,
        selections: {},
        authentication: member.authentication,
      }),
    ).toThrow('Reserved Actor name system');
  });

  it('keeps canonical queries when narrowing exposure and accepts literal lists starting with identity', () => {
    const db = makeQueryDbVersion({ models: { receipt: receiptV1 } });
    const viewer = makeActor({
      definition: defineServiceActor({ name: 'viewer' }),
      version: 1,
      db,
      exposedModels: db.models,
      session: {},
      authentication: {
        identity: chat,
        credentialsSchema: Schema.String,
        authenticate: () => Effect.die('unused'),
      },
      selections: {
        receipt: db.findMany(receiptV1, {
          where: { recipient: { in: ['identity', 'billing'] } },
        }),
      },
    });
    const receipt = makeLimitedModel({
      definition: { name: 'receipt', abbreviation: 'rcp' },
      version: 1,
      attributes: { recipient: receiptV1.attributes.recipient },
      indexes: [],
    });
    const limited = upgradeActor({
      from: viewer,
      exposedModels: { receipt },
    });
    expect(limited.db.models.receipt).toBe(receiptV1);
    expect(limited.capturedSelections.receipt).toBe(
      viewer.capturedSelections.receipt,
    );
    expect(limited.exposedModels.receipt).toBe(receipt);
    const mail = makeService({
      definition: { name: 'mail' },
      version: 1,
      actors: { viewer: limited },
      models: db.models,
    });
    const system = makeSystem({
      name: 'chat',
      aggregates: {},
      services: { mail: { releases: { 1: mail } } },
    });
    expect(Schema.is(SystemSpecSchema)(makeSystemSpec({ system }))).toBe(true);
    expect(Schema.is(ReleaseSpecSchema)(makeReleaseSpec(mail))).toBe(true);
  });

  function privateGrants() {
    const db = makeQueryDbVersion({
      models: { ...messageModels, receipt: receiptV1 },
    });
    const reportAbuse = makeContract({
      definition: defineAggregateContract('reportAbuse'),
      version: 1,
      payload: { sender: chat.userId },
      operations: { report: receiptV1.operations.create },
      program: ({ payload, operations }) =>
        operations.report({
          resourceId: 'rcp_report',
          attributes: {
            recipient: payload.sender,
            deliveryState: 'pending',
            providerReference: null,
            failureMessage: null,
            continuationCommandId: null,
          },
        }),
    });
    const reporter = upgradeActor({
      from: member,
      db,
      contracts: { reportAbuse },
      exposedModels: { message: null },
      selections: { receipt: db.findMany(receiptV1) },
    });
    const reader = upgradeActor({
      from: reporter,
      contracts: { reportAbuse: null },
    });
    return { db, reporter, reader };
  }

  it('registers private write-only grants after withdrawal', () => {
    const { db, reader } = privateGrants();
    const team = makeAggregate({
      definition: { name: 'team' },
      version: 1,
      models: db.models,
      actors: { member: reader },
    });
    const system = makeSystem({
      name: 'chat',
      aggregates: { team: { releases: { 1: team } } },
    });
    const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
      JSON.parse(JSON.stringify(makeSystemSpec({ system }))),
    );
    const registered = spec.aggregates.team?.actorVersions.member?.[4];
    expect(registered?.contracts).toEqual({ send: 2 });
    expect(registered?.historicalContracts).toEqual({ reportAbuse: 1 });
    expect(registered?.identityBindings?.reportAbuse?.contractVersion).toBe(1);
    expect(registered?.exposedModels).toEqual({});
    const unselected = structuredClone(spec);
    Reflect.deleteProperty(
      unselected.aggregates.team!.actorVersions.member![4]!.selections,
      'receipt',
    );
    expect(Schema.is(SystemSpecSchema)(unselected)).toBe(false);
    const forged = structuredClone(makeReleaseSpec(team));
    Object.assign(forged.actors.member!.selections.receipt!.definition, {
      config: ['identity', 'unknown'],
    });
    expect(Schema.is(ReleaseSpecSchema)(forged)).toBe(false);
    const missingModel = structuredClone(makeReleaseSpec(team));
    Reflect.deleteProperty(missingModel.models, 'receipt');
    expect(Schema.is(ReleaseSpecSchema)(missingModel)).toBe(false);
  });

  it.each([
    ['active', 'reporter'],
    ['withdrawn', 'reader'],
  ] as const)('rejects an unselected %s write-only grant', (_, actor) => {
    const grants = privateGrants();
    const { db } = grants;
    const previous = grants[actor];
    const missing = upgradeActor({
      from: previous,
      selections: { receipt: null },
    });
    const invalid = makeAggregate({
      definition: { name: 'team' },
      version: 1,
      models: db.models,
      actors: { member: missing },
    });
    expect(() =>
      makeSystem({
        name: 'chat',
        aggregates: { team: { releases: { 1: invalid } } },
      }),
    ).toThrow('reportAbuse requires selection receipt');
  });

  it('requires a selection for a read even when the release declares its model', () => {
    const db = makeQueryDbVersion({
      models: { ...messageModels, receipt: receiptV1 },
    });
    const readReceipt = makeContract({
      definition: defineAggregateContract('readReceipt'),
      version: 1,
      payload: {},
      models: { receipt: { model: receiptV1, fields: ['recipient'] } },
      operations: { create: messageV1.operations.create },
      program: ({ db, operations }) =>
        Effect.gen(function* () {
          const receipt = yield* db.findFirst(receiptV1);
          if (receipt) {
            yield* operations.create({
              resourceId: 'msg_follow_up',
              attributes: { author: receipt.recipient, body: 'Follow up' },
            });
          }
        }),
    });
    const actor = upgradeActor({
      from: member,
      db,
      contracts: { readReceipt },
    });
    const team = makeAggregate({
      definition: { name: 'team' },
      version: 1,
      models: db.models,
      actors: { member: actor },
    });
    expect(() =>
      makeSystem({
        name: 'chat',
        aggregates: { team: { releases: { 1: team } } },
      }),
    ).toThrow('readReceipt requires selection receipt');
  });

  it('preserves a protected sender on a Service command', () => {
    const sendMessage = makeContract({
      definition: defineServiceContract('sendMessage'),
      version: 2,
      payload: { sender: chat.userId },
      operations: { create: messageV1.operations.create },
      program: ({ payload, operations }) =>
        operations.create({
          resourceId: 'msg_sent',
          attributes: { author: payload.sender, body: 'Hello' },
        }),
    });
    expect(sendMessage.payload.sender).toBe(chat.userId);
    const operator = makeActor({
      definition: defineServiceActor({ name: 'operator' }),
      version: 4,
      authentication: {
        identity: renamed,
        credentialsSchema: Schema.String,
        authenticate: ({ credentials }) =>
          Effect.succeed({ identity: { chatUserId: credentials }, claims: {} }),
      },
      db: member.db,
      selections: messageSelections,
      contracts: { sendMessage },
    });
    const service = makeService({
      definition: { name: 'mail' },
      version: 3,
      models: messageModels,
      actors: { operator },
    });
    const system = makeSystem({
      name: 'chat',
      aggregates: {},
      services: { mail: { releases: { 3: service } } },
    });
    const spec = Schema.decodeUnknownSync(SystemSpecSchema)(
      JSON.parse(JSON.stringify(makeSystemSpec({ system }))),
    );
    const release = Schema.decodeUnknownSync(ReleaseSpecSchema)(
      JSON.parse(JSON.stringify(makeReleaseSpec(service))),
    );
    expect(release.actors.operator).toEqual(
      spec.services.mail?.actorVersions.operator?.[4],
    );
    expect(release.actors.operator?.identityBindings).toEqual({
      sendMessage: {
        contractVersion: 2,
        identityBindings: { sender: 'chatUserId' },
      },
    });
    expect(release.actors.operator?.session).toBeUndefined();
    expect(service.contracts).toEqual({});
    assert('service' in release);
    expect(release.service.trustedContracts).toEqual({});
    expect(release.service.contracts).toEqual({ sendMessage: 2 });
  });

  it('permits only string identities and the Aggregate address as placeholders', () => {
    const db = makeQueryDbVersion({ models: { receipt: receiptV1 } });
    const authentication = {
      identity: makeIdentity({ id: primitives.integer() }),
      credentialsSchema: Schema.String,
      authenticate: () => Effect.die('unused'),
    };
    const props = {
      version: 1,
      db,
      authentication,
      selections: {
        receipt: db.findMany(receiptV1, {
          where: { recipient: { eq: sql.placeholder('aggregateId') } },
        }),
      },
    };
    const actor = makeActor({
      ...props,
      definition: defineAggregateActor({ name: 'viewer' }),
    });
    expect(
      actor.capturedSelections.receipt.bind({ aggregateId: 'box' }).params,
    ).toContain('box');
    expect(() =>
      makeActor({
        ...props,
        definition: defineServiceActor({ name: 'viewer' }),
      }),
    ).toThrow('aggregateId');
    expect(() =>
      makeActor({
        ...props,
        definition: defineServiceActor({ name: 'operator' }),
        selections: {
          receipt: db.findMany(receiptV1, {
            where: { recipient: { eq: sql.placeholder('id') } },
          }),
        },
      }),
    ).toThrow('id');
  });

  it('binds a selection to the declared identity and refuses claims-only placeholders', () => {
    const db = makeQueryDbVersion({ models: { receipt: receiptV1 } });
    const policy = {
      version: 1,
      db,
      exposedModels: db.models,
      session: {},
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
    const actor = makeActor({
      definition: defineAggregateActor({ name: 'viewer' }),
      ...policy,
      authentication: {
        ...authentication,
        identity: makeIdentity({ ...chat, role: primitives.text() }),
      },
    });
    expect(
      actor.capturedSelections.receipt.bind({
        role: 'reviewer',
        userId: Unrecorded,
      }).params,
    ).toContain('reviewer');
    expect(() =>
      actor.capturedSelections.receipt.bind({ role: Unrecorded }),
    ).toThrow(UnrecordedFact);
    expect(() =>
      makeActor({
        definition: defineAggregateActor({ name: 'other' }),
        ...policy,
        authentication,
      }),
    ).toThrow('role');
  });

  it.effect(
    'uses the supplied trusted sender and enforces the verified Session sender',
    () =>
      Effect.gen(function* () {
        const team = makeAggregate({
          definition: { name: 'team' },
          version: 2,
          contracts: { send },
          models: messageModels,
          actors: { member },
        });
        const system = makeSystem({
          name: 'chat',
          aggregates: { team: { releases: { 2: team } } },
        });
        const definition = makeAggregateSessionDefinition<typeof system>()({
          identity: renamed,
          systemName: 'chat',
          aggregateName: 'team',
          aggregateVersion: 2,
          actorName: 'member',
          actorVersion: 2,
          sessionName: 'team',
          models: messageModels,
          contracts: { send },
        });
        const harness = yield* makeSystemHarness({ system });
        const trusted = yield* harness.systemApi
          .getAggregateApi(team, 'red')
          .send({ sender: 'trusted', body: 'hello' });
        expect(trusted).toMatchObject({ _tag: 'Success', success: 'trusted' });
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
        expect(outcome).toEqual({
          _tag: 'Success',
          success: 'alice',
          finalizedAt: expect.any(Date),
        });
      }),
  );

  const accessSession = Effect.gen(function* () {
    const roles: string[] = [];
    let initialized = false;
    const claimsSchema = Schema.Struct({ role: Schema.String });
    const post = makeContract({
      definition: defineAggregateContract('post'),
      version: 1,
      payload: { author: chat.userId },
      operations: { create: messageV1.operations.create },
      program: ({ payload, operations }) =>
        operations.create({
          resourceId: 'msg_post',
          attributes: { author: payload.author, body: 'Welcome' },
        }),
    });
    const moderator = makeActor({
      definition: defineAggregateActor({ name: 'moderator' }),
      version: 1,
      authentication: {
        identity: chat,
        credentialsSchema: Schema.String,
        claimsSchema,
        authenticate: props => {
          const { credentials } = props;
          return Effect.succeed({
            identity: { userId: credentials },
            claims: { role: 'editor' },
          });
        },
      },
      db: messageDb,
      exposedModels: messageModels,
      session: {
        initialize: {
          command: post,
          payload: () =>
            Effect.sync(() => {
              initialized = true;
            }),
        },
      },
      selections: messageSelections,
      accessSchema: Schema.Struct({ role: Schema.NonEmptyString }),
      authorize: props => {
        const { claims } = props;
        return Effect.succeed({ role: claims.role, ignored: 'private' });
      },
      guards: {
        post: props => {
          const { access, claims } = props;
          return Effect.gen(function* () {
            expect(claims.role).toBe('editor');
            expect(Object.keys(access)).toEqual(['role']);
            roles.push(yield* access.role);
          });
        },
      },
      contracts: { post },
    });
    const board = makeAggregate({
      definition: { name: 'board' },
      version: 1,
      models: messageModels,
      actors: { moderator },
    });
    const system = makeSystem({
      name: 'discussion',
      aggregates: { board: { releases: { 1: board } } },
    });
    const definition = makeAggregateSessionDefinition<typeof system>()({
      identity: chat,
      systemName: 'discussion',
      aggregateName: 'board',
      aggregateVersion: 1,
      actorName: 'moderator',
      actorVersion: 1,
      sessionName: 'edit',
      models: messageModels,
      contracts: { post },
    });
    const harness = yield* makeSystemHarness({ system });
    const input = {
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
    } as const;
    return {
      harness,
      moderator,
      input,
      roles,
      isInitialized: () => initialized,
    };
  });

  it.effect.each([
    {
      name: 'missing output',
      policy: () => Effect.void,
      code: 'session-access-unavailable',
    },
    {
      name: 'malformed field',
      policy: () => Effect.succeed({ role: 1 }),
      code: 'session-access-unavailable',
    },
    {
      name: 'failed refinement',
      policy: () => Effect.succeed({ role: '' }),
      code: 'session-access-unavailable',
    },
    {
      name: 'unrecorded marker in fresh access',
      policy: () => Effect.succeed({ role: Unrecorded }),
      code: 'session-access-unavailable',
    },
    {
      name: 'explicit denial',
      policy: () => Effect.fail(new ActorAccessDenied()),
      code: 'session-access-revoked',
    },
  ])(
    'checks Actor access before Session initialization and guards for $name',
    ({ policy, code }) =>
      Effect.gen(function* () {
        const { harness, moderator, input, roles, isInitialized } =
          yield* accessSession;
        Reflect.set(moderator, 'authorize', policy);
        const opened = yield* Effect.exit(harness.openAggregateSession(input));
        expect(opened).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ error: { code } }] },
        });
        expect(isInitialized()).toBe(false);
        expect(roles).toEqual([]);
      }),
  );

  it.effect(
    'gives the guard only declared access after Session initialization',
    () =>
      Effect.gen(function* () {
        const { harness, input, roles, isInitialized } = yield* accessSession;
        const session = yield* harness.openAggregateSession(input);
        expect(isInitialized()).toBe(true);
        yield* executeAggregateSessionCommand({
          session,
          contractName: 'post',
          payload: {},
        });
        expect(roles).toEqual(['editor']);
      }),
  );

  it.each(
    [
      null,
      false,
      [],
      {},
      { representation: { _tag: 'String' }, references: {} },
    ].map(accessSchema => ({ accessSchema })),
  )(
    'refuses a malformed retained Actor access schema $accessSchema',
    ({ accessSchema }) => {
      const actor = makeActorSpec(member);
      expect(Schema.is(ActorSpecSchema)({ ...actor, accessSchema })).toBe(
        false,
      );
    },
  );

  it('rejects an access schema without an authenticated authorization policy', () => {
    const accessSchema = Schema.Struct({ role: Schema.String });
    const props = {
      definition: defineServiceActor({ name: 'reader' }),
      version: 1,
      db: member.db,
      selections: {},
      authentication: member.authentication,
    };
    expect(() =>
      Reflect.apply(makeActor, undefined, [{ ...props, accessSchema }]),
    ).toThrow('authorize');
    expect(() =>
      Reflect.apply(makeActor, undefined, [
        { ...props, authorize: policy, accessSchema: Schema.String },
      ]),
    ).toThrow('accessSchema');
  });

  it.effect(
    'consumes historical access only when a guard yields its field',
    () =>
      Effect.gen(function* () {
        const accessSchema = Schema.Struct({
          role: Schema.Literals(['admin', 'member']),
          department: Schema.NullOr(Schema.String),
        });
        const forbidden = AggregateError.schema({ code: 'moderator-required' });
        const guard = Effect.fnUntraced(function* (facts: {
          role: 'admin' | 'member';
          department: string | null | typeof Unrecorded;
        }) {
          const { access } = guardAccess(accessSchema, facts);
          assert(access);
          const { department, role } = access;
          assert(department && role);
          if ((yield* role) === 'admin') return;
          if ((yield* department) !== 'moderation') {
            return yield* forbidden.make();
          }
        });

        yield* guard({ role: 'admin', department: Unrecorded });
        const unavailable = yield* Effect.exit(
          guard({ role: 'member', department: Unrecorded }),
        );
        expect(unavailable).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ defect: expect.any(UnrecordedFact) }] },
        });
        const refused = yield* Effect.exit(
          guard({ role: 'member', department: null }),
        );
        expect(refused).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ error: { code: 'moderator-required' } }] },
        });
      }),
  );

  it('retains the access schema and protects inherited guard inputs', () => {
    const accessSchema = Schema.Struct({
      role: Schema.String,
    });
    const reader = upgradeActor({
      from: member,
      accessSchema,
      authorize: () => Effect.succeed({ role: 'reader' }),
      up: { access: () => ({ role: Unrecorded }) as const },
      guards: {
        send: ({ access }) => access.role.pipe(Effect.asVoid),
      },
    });
    const inherited = upgradeActor({ from: reader });
    expect(inherited.accessSchema).toBe(accessSchema);
    expect(inherited.authorize).toBe(reader.authorize);
    expect(inherited.guards.send).toBe(reader.guards.send);
    const nonEmpty = upgradeActor({
      from: reader,
      accessSchema: Schema.Struct({ role: Schema.NonEmptyString }),
      authorize: () => Effect.succeed({ role: 'reader' }),
    });
    expect(nonEmpty.guards.send).toBe(reader.guards.send);
    const narrowed = upgradeActor({
      from: nonEmpty,
      accessSchema: Schema.Struct({
        role: Schema.String.check(Schema.isMinLength(2)),
      }),
      authorize: () => Effect.succeed({ role: 'reader' }),
    });
    expect(narrowed.guards.send).toBe(reader.guards.send);
    expect(makeActorSpec(narrowed).accessSchema).not.toEqual(
      makeActorSpec(nonEmpty).accessSchema,
    );
    const extended = upgradeActor({
      from: reader,
      accessSchema: Schema.Struct({
        role: Schema.String.check(Schema.isMinLength(1)),
        department: Schema.String,
      }),
      authorize: () => Effect.succeed({ role: 'reader', department: 'news' }),
      up: { access: access => ({ ...access, department: Unrecorded }) },
    });
    expect(extended.guards.send).toBe(reader.guards.send);
    expect(() =>
      Reflect.apply(upgradeActor, undefined, [
        {
          from: reader,
          accessSchema: Schema.Struct({ canRead: Schema.Boolean }),
          authorize: () => Effect.succeed({ canRead: true }),
        },
      ]),
    ).toThrow(
      'Inherited guard member.send requires its original access field role',
    );
  });

  it.each([
    { name: 'empty fields', schema: Schema.Struct({}) },
    {
      name: 'nested empty fields',
      schema: Schema.Struct({ data: Schema.Struct({}) }),
    },
    {
      name: 'unrepresented refinement',
      schema: Schema.Struct({
        role: Schema.String.check(Schema.makeFilter(role => role === 'editor')),
      }),
    },
  ])('rejects an access declaration with $name', ({ schema }) => {
    expect(() =>
      Reflect.apply(upgradeActor, undefined, [
        {
          from: member,
          accessSchema: schema,
          authorize: () => Effect.succeed({ role: 'editor' }),
        },
      ]),
    ).toThrow('accessSchema');
  });

  it('rejects raw Actor fields even when the type checker is bypassed', () => {
    expect(() =>
      upgradeActor({
        from: member,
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

describe('historical Actor facts', () => {
  const identity = makeIdentity({
    userId: primitives.text(),
    organizationId: primitives.text(),
  });
  const emptyTrash = makeContract({
    definition: defineServiceContract('emptyTrash'),
    version: 1,
    payload: {},
    operations: { create: messageV1.operations.create },
    program: ({ operations }) =>
      operations.create({
        resourceId: 'msg_empty_trash',
        attributes: { author: 'bob', body: 'emptied trash' },
      }),
  });
  const member = makeActor({
    definition: defineServiceActor({ name: 'member' }),
    version: 1,
    db: makeQueryDbVersion({ models: { message: messageV1 } }),
    selections: {},
    contracts: { emptyTrash },
    authentication: {
      identity,
      credentialsSchema: Schema.String,
      authenticate: () => Effect.die('unused'),
    },
    accessSchema: Schema.Struct({
      organizationId: Schema.String,
      role: Schema.Literals(['admin', 'member']),
      note: Schema.NullOr(Schema.String),
      legacyDesk: Schema.String,
      profile: Schema.Struct({
        desk: Schema.String,
        building: Schema.optionalKey(Schema.String),
      }),
    }),
    authorize: () => Effect.die('unused'),
  });
  const nextIdentity = makeIdentity({
    userId: identity.userId,
    teamId: identity.organizationId,
  });
  const { legacyDesk: _legacyDesk, ...accessFields } =
    member.accessSchema.fields;
  const nextAccessSchema = Schema.Struct({
    ...accessFields,
    department: Schema.String,
  });
  const next = upgradeActor({
    from: member,
    authentication: {
      ...member.authentication,
      identity: nextIdentity,
      authenticate: () => Effect.die('unused'),
    },
    accessSchema: nextAccessSchema,
    authorize: () => Effect.die('unused'),
    up: {
      identity: ({ userId, organizationId }) => ({
        userId,
        teamId: organizationId,
      }),
      access: access =>
        ({
          ...access,
          department: Unrecorded,
          profile:
            access.profile === Unrecorded
              ? Unrecorded
              : { ...access.profile, surplus: undefined },
        }) as const,
    },
    down: {
      identity: ({ userId, teamId }) => ({ userId, organizationId: teamId }),
      access: access => ({ ...access, legacyDesk: Unrecorded }) as const,
    },
  });
  const newest = upgradeActor({
    from: next,
    accessSchema: Schema.Struct({
      ...nextAccessSchema.fields,
      profile: Schema.Struct({ desk: Schema.String }),
    }),
  });
  const original = {
    identity: { userId: 'bob', organizationId: 'red' },
    claims: {},
  };
  const originalAccess = {
    organizationId: 'blue',
    role: 'admin',
    note: null,
    legacyDesk: 'north',
    profile: { desk: 'B5', building: 'warehouse' },
  };

  it.effect(
    'adapts the admitted identity independently of execution access across hops',
    () =>
      Effect.gen(function* () {
        for (const organizationId of ['red', 'blue']) {
          const receiving = yield* receivingActorFacts({
            actor: newest,
            fromVersion: 1,
            original,
            originalAccess: { ...originalAccess, organizationId },
            contract: emptyTrash,
            payload: {},
          });
          expect(receiving.actorClaims).toEqual({
            identity: { userId: 'bob', teamId: 'red' },
            claims: {},
          });
          expect(receiving.access).toEqual({
            organizationId,
            role: 'admin',
            note: null,
            department: Unrecorded,
            profile: { desk: 'B5' },
          });
        }
        expect(original.identity).toEqual({
          userId: 'bob',
          organizationId: 'red',
        });
        expect(originalAccess).toEqual({
          organizationId: 'blue',
          role: 'admin',
          note: null,
          legacyDesk: 'north',
          profile: { desk: 'B5', building: 'warehouse' },
        });
      }),
  );

  it.effect(
    'round-trips prepared reverse facts and projects away surplus access fields',
    () =>
      Effect.gen(function* () {
        const newerAccess = {
          organizationId: 'blue',
          role: 'admin',
          note: null,
          department: 'shipping',
          profile: { desk: 'B5' },
        };
        const newerFacts = {
          identity: { userId: 'bob', teamId: 'red' },
          claims: {},
        };
        const prepared = yield* prepareDownFacts({
          actor: newest,
          original: newerFacts,
          originalAccess: newerAccess,
          receivingActorVersion: 1,
        });
        const wire = Schema.fromJsonString(Schema.NullOr(DownFactsSchema));
        const restored = Schema.decodeUnknownSync(wire)(
          Schema.encodeSync(wire)(prepared),
        );
        expect(restored?.access?.note).toEqual({ value: null });
        expect(restored?.access?.legacyDesk).toBeNull();
        expect(restored?.access).not.toHaveProperty('department');
        const receiving = yield* receivingActorFacts({
          actor: member,
          fromVersion: 3,
          original: newerFacts,
          downFacts: restored,
          contract: emptyTrash,
          payload: {},
        });
        expect(receiving).toEqual({
          actorClaims: original,
          access: {
            ...originalAccess,
            legacyDesk: Unrecorded,
            profile: { desk: 'B5' },
          },
        });
      }),
  );

  it.effect(
    'adapts scheduled identity and access without historical claims',
    () =>
      Effect.gen(function* () {
        const newer = yield* receivingScheduledActorFacts(
          newest,
          1,
          original.identity,
          originalAccess,
          null,
        );
        expect(newer.identity).toEqual({ userId: 'bob', teamId: 'red' });
        expect(newer.access).toMatchObject({
          role: 'admin',
          note: null,
          department: Unrecorded,
        });
        const down = yield* prepareScheduledDownFacts(
          newest,
          1,
          newer.identity,
          { ...newer.access, department: 'shipping' },
        );
        const wire = Schema.fromJsonString(
          Schema.NullOr(ScheduledDownFactsSchema),
        );
        const restored = Schema.decodeUnknownSync(wire)(
          Schema.encodeSync(wire)(down),
        );
        expect(restored).not.toHaveProperty('claims');
        const older = yield* receivingScheduledActorFacts(
          member,
          3,
          newer.identity,
          { ...newer.access, department: 'shipping' },
          restored,
        );
        expect(older.identity).toEqual(original.identity);
        expect(older.access).toMatchObject({
          role: 'admin',
          note: null,
          legacyDesk: Unrecorded,
        });
      }),
  );

  it.effect(
    'checks recorded values and refinements beside unavailable fields',
    () =>
      Effect.gen(function* () {
        const refined = upgradeActor({
          from: next,
          accessSchema: Schema.Struct({
            ...next.accessSchema.fields,
            note: Schema.NullOr(Schema.NonEmptyString),
          }),
          up: {
            access: access => ({ ...access, note: '' }),
          },
          authorize: () => Effect.die('unused'),
        });
        const error = yield* Effect.exit(
          adaptActorFacts({
            newest: refined,
            fromVersion: 1,
            toVersion: 3,
            original,
            originalAccess,
          }),
        );
        expect(error).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [
              {
                _tag: 'Fail',
                error: { code: 'actor-facts-adapter-output-invalid' },
              },
            ],
          },
        });
      }),
  );

  it.effect(
    'rejects malformed source facts before an adapter can replace their values',
    () =>
      Effect.gen(function* () {
        const error = yield* Effect.exit(
          adaptActorFacts({
            newest,
            fromVersion: 1,
            toVersion: 3,
            original,
            originalAccess: { ...originalAccess, note: Unrecorded },
          }),
        );
        expect(error).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [{ _tag: 'Fail', error: { code: 'actor-facts-invalid' } }],
          },
        });
      }),
  );

  it.effect(
    'keeps explicit reverse refusal distinct from defective adapters',
    () =>
      Effect.gen(function* () {
        const refuse = upgradeActor({
          from: member,
          down: { access: (): typeof DownAdapterRefused => DownAdapterRefused },
        });
        const refusal = yield* Effect.exit(
          prepareDownFacts({
            actor: refuse,
            original,
            originalAccess,
            receivingActorVersion: 1,
          }),
        );
        expect(refusal).toMatchObject({
          _tag: 'Failure',
          cause: { reasons: [{ _tag: 'Fail', error: DownAdapterRefused }] },
        });

        for (const { code, up } of [
          { code: 'actor-facts-adapter-missing', up: {} },
          {
            code: 'actor-facts-adapter-output-invalid',
            up: { access: () => ({ department: 42 }) },
          },
          {
            code: 'actor-facts-adapter-failed',
            up: {
              access: () => {
                throw new Error('conversion failed');
              },
            },
          },
        ]) {
          const newest = Reflect.apply(upgradeActor, undefined, [
            {
              from: member,
              accessSchema: nextAccessSchema,
              authorize: () => Effect.die('unused'),
              up,
            },
          ]);
          const failure = yield* Effect.exit(
            adaptActorFacts({
              newest,
              fromVersion: 1,
              toVersion: 2,
              original,
              originalAccess,
            }),
          );
          expect(failure).toMatchObject({
            _tag: 'Failure',
            cause: { reasons: [{ _tag: 'Fail', error: { code } }] },
          });
        }
      }),
  );
});
