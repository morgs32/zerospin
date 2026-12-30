import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';
import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import type { ISystemHarnessApplicationApi } from '@zerospin/core/testing/systemHarness/types';
import { Deferred, Effect, Exit, Fiber, Layer, Schema } from 'effect';
import { TestClock } from 'effect/testing';
import { assert, type Equals } from 'tsafe';

import { readCommandIdV1 } from './fixtures/harness/readCommandIdV1.ts';
import { readerV1 } from './fixtures/harness/readerV1.ts';
import { mailboxMessageV1 } from './fixtures/mailboxMessageV1.ts';
import { binding, makeInbox } from './fixtures/makeInbox.ts';
import { messageV1 } from './fixtures/messageV1.ts';

const invalidGrant = 'command-admission-grant-invalid';
const facts = { identity: { userId: 'bob' }, claims: {} };

describe('Service harness admission', () => {
  const orders = defineService({ name: 'orders' });
  const setup = Effect.gen(function* () {
    const commandIds: string[] = [];
    const extension = makeServiceContractExtension(readCommandIdV1, {
      models: {},
      operations: { create: messageV1.operations.create },
      program: input =>
        Effect.gen(function* () {
          expect(Object.keys(input).sort()).toEqual([
            'commandId',
            'db',
            'failures',
            'operations',
            'payload',
          ]);
          commandIds.push(input.commandId);
          yield* input.operations.create({
            resourceId: `msg_${input.commandId}`,
            attributes: { author: 'reader', body: 'command executed' },
          });
        }),
    });
    const props = {
      version: 1,
      models: { message: messageV1 },
      contracts: { readCommandId: readCommandIdV1 },
      actors: { reader: readerV1 },
      extensions: { readCommandId: extension },
    } as const;
    const release = makeService({ definition: orders, ...props });
    const boundApi = yield* Deferred.make<ISystemHarnessApplicationApi>();
    const harness = yield* makeSystemHarness({
      system: makeSystem({
        name: 'shop',
        aggregates: {},
        services: { orders: { releases: { 1: release } } },
      }),
      layer: api => Layer.effectDiscard(Deferred.succeed(boundApi, api)),
    });
    const api = yield* Deferred.await(boundApi);
    return { props, release, api, commandIds, harness };
  });
  const origins = [
    { origin: 'direct' },
    {
      origin: 'session',
      sessionName: 'orders',
      sessionId: 'sesn_orders',
      nodeId: 'node_orders',
      sessionIndex: 1,
      pushIndex: 1,
    },
  ] as const;
  it.effect.each(origins)('checks $origin grant before payload', origin =>
    Effect.gen(function* () {
      const { harness, commandIds } = yield* setup;
      const command = {
        ...origin,
        id: 'cmd_read',
        kind: 'actor',
        serviceName: 'orders',
        serviceVersion: 1,
        actorName: 'reader',
        actorVersion: 1,
        claims: facts,
        commandName: 'readCommandId',
        contractVersion: 1,
        payload: {},
      } as const;
      const stale = harness.push({
        ...command,
        contractVersion: 2,
        payload: null,
      });
      assert<Equals<Effect.Success<typeof stale>, never>>();
      const refused = yield* Effect.exit(stale);
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: invalidGrant },
      });
      expect(commandIds).toEqual([]);
      const result = yield* harness.push(command);
      assert<Equals<typeof result, string>>();
      expect(result).toBe('executed');
      expect(commandIds).toEqual(['cmd_read']);
    }),
  );

  it.effect.each(origins)(
    'checks the $origin payload before comparing the protected author',
    origin =>
      Effect.gen(function* () {
        const calls: string[] = [];
        const models = { message: messageV1 };
        const db = makeQueryDbVersion({ models });
        const recordAuthor = makeContract({
          definition: defineServiceContract('recordAuthor'),
          version: 1,
          payload: { authorId: readerV1.authentication.identity.userId },
          operations: { create: messageV1.operations.create },
          program: ({ payload, operations }) => {
            calls.push(payload.authorId);
            return operations.create({
              resourceId: 'msg_authored',
              attributes: { author: payload.authorId, body: 'Submitted' },
            });
          },
        });
        const author = makeActor({
          definition: defineServiceActor({ name: 'author' }),
          version: 1,
          db,
          selections: { message: db.findMany(messageV1) },
          exposedModels: models,
          session: {},
          authentication: readerV1.authentication,
          authorize: () =>
            Effect.sync(() => {
              calls.push('authorize');
            }),
          contracts: { recordAuthor },
        });
        const release = makeService({
          definition: orders,
          version: 1,
          actors: { author },
          models,
        });
        const harness = yield* makeSystemHarness({
          system: makeSystem({
            name: 'shop',
            aggregates: {},
            services: { orders: { releases: { 1: release } } },
          }),
        });
        const command = {
          ...origin,
          id: 'cmd_author',
          kind: 'actor',
          serviceName: 'orders',
          serviceVersion: 1,
          actorName: 'author',
          actorVersion: 1,
          claims: facts,
          commandName: 'recordAuthor',
          contractVersion: 1,
        } as const;
        for (const [payload, code] of [
          [{}, 'encode-command-payload-failed'],
          [{ authorId: 'other' }, 'command-payload-identity-mismatch'],
        ] as const) {
          const refused = yield* Effect.exit(
            harness.push({ ...command, payload }),
          );
          expect(Exit.findErrorOption(refused)).toMatchObject({
            value: { code },
          });
          expect(calls).toEqual([]);
        }
        yield* harness.push({ ...command, payload: { authorId: 'bob' } });
        expect(calls).toEqual(['authorize', 'authorize', 'bob']);
      }),
  );

  it.effect('refuses a lookalike release before the extension runs', () =>
    Effect.gen(function* () {
      const { api, props, commandIds } = yield* setup;
      const other = makeService({ definition: orders, ...props });
      const error = yield* Effect.flip(
        api.getServiceApi(other).readCommandId({}),
      );
      expect(error.code).toBe('system-harness-owner-unregistered');
      expect(commandIds).toEqual([]);
    }),
  );
  it.effect('refuses excess fields on an empty direct payload', () =>
    Effect.gen(function* () {
      const { api, release, commandIds } = yield* setup;
      const service = api.getServiceApi(release);
      const error = yield* Effect.flip(
        // @ts-expect-error A zero-field payload rejects unexpected input at both boundaries.
        service.readCommandId({ unexpected: true }),
      );
      expect(error.code).toBe('validate-command-payload-failed');
      expect(commandIds).toEqual([]);
    }),
  );
  it.effect(
    'exposes distinct command IDs to concurrent Service extensions',
    () =>
      Effect.gen(function* () {
        const { api, release, commandIds } = yield* setup;
        const invocation = api.getServiceApi(release).readCommandId({});
        const outcomes = yield* Effect.all([invocation, invocation], {
          concurrency: 2,
        });

        const success = {
          _tag: 'Success',
          success: 'executed',
          finalizedAt: expect.any(Date),
        };
        expect(outcomes).toEqual([success, success]);
        const id = expect.stringMatching(
          /^cmd_orders_[0-9a-f]{8}-[0-9a-f]{4}-7/u,
        );
        expect(commandIds).toEqual([id, id]);
        expect(new Set(commandIds).size).toBe(2);
      }),
  );
});

describe('Aggregate harness admission', () => {
  const claims = {
    ...facts,
    projection: {},
    identityBindings: {},
    aggregateId: 'box',
  };

  const submission = {
    ...binding,
    aggregateId: claims.aggregateId,
    claims,
    kind: 'actor',
    origin: 'session',
    commandName: 'append',
    contractVersion: 1,
    payload: {},
    nodeId: 'node_first',
    sessionId: 'sesn_first',
    sessionIndex: 1,
    pushIndex: 1,
  } as const;

  it.effect(
    'refuses a direct call to another Actor’s grant before decoding',
    () =>
      Effect.gen(function* () {
        const { system, reads, state } = makeInbox();
        const harness = yield* makeSystemHarness({ system });
        const command = {
          id: 'cmd_append',
          kind: 'actor',
          origin: 'direct',
          aggregateName: 'mailbox',
          aggregateVersion: 1,
          aggregateId: 'box',
          actorName: 'web',
          actorVersion: 1,
          claims: facts,
          commandName: 'append',
          contractVersion: 1,
          payload: {},
        } as const;
        const archive = harness.push({
          ...command,
          commandName: 'archive',
          payload: null,
        });
        assert<Equals<Effect.Success<typeof archive>, never>>();
        const refused = yield* Effect.exit(archive);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: invalidGrant },
        });
        expect(reads).toEqual([]);
        expect(state.executions).toBe(0);
        const result = yield* harness.push(command);
        assert<Equals<typeof result, number>>();
        expect(result).toBe(1);
      }),
  );

  const unregistered = 'system-harness-owner-unregistered';
  const invalidClaims = 'command-claims-unsupported';
  const invalid = 'system-harness-command-invalid';
  it.effect.each([
    { changed: { aggregateName: 'other' }, code: unregistered },
    { changed: { aggregateVersion: 2 }, code: unregistered },
    { changed: { aggregateId: '' }, code: unregistered },
    { changed: { actorName: 'other' }, code: invalidGrant },
    { changed: { actorVersion: 2 }, code: invalidGrant },
    { changed: { commandName: 'archive', payload: null }, code: invalidGrant },
    { changed: { commandName: 'other' }, code: invalidGrant },
    { changed: { contractVersion: 2 }, code: invalidGrant },
    {
      changed: { claims: { ...claims, unexpected: true } },
      code: invalidClaims,
    },
    { changed: { claims: { ...claims, userId: '' } }, code: invalidClaims },
    {
      changed: { claims: { ...claims, expiresAt: 0 } },
      code: 'session-access-expired',
    },
    {
      changed: { aggregateId: 'other' },
      code: 'aggregate-command-scope-mismatch',
    },
    { changed: { nodeId: '' }, code: invalid },
    { changed: { sessionName: '' }, code: invalid },
    { changed: { pushIndex: 0 }, code: invalid },
    { changed: { pushIndex: 1.5 }, code: invalid },
    { changed: { pushIndex: 2 ** 53 }, code: invalid },
  ])('refuses %j before policy or execution', ({ changed, code }) =>
    Effect.gen(function* () {
      const { system, state, reads } = makeInbox();
      const harness = yield* makeSystemHarness({ system });
      state.access = Effect.succeed(false);
      const command = { ...submission, id: 'cmd_invalid', ...changed } as const;
      expect((yield* Effect.flip(harness.push(command))).code).toBe(code);
      expect(reads).toEqual([]);
      expect(state.executions).toBe(0);
    }),
  );

  it.effect.each([
    { nodeId: 'node_other' },
    { pushIndex: 2 },
    { sessionName: 'other' },
    { claims: { ...claims, identity: { userId: 'other' } } },
  ])('withholds a retained result from a retry with %j', changed =>
    Effect.gen(function* () {
      const { system, state } = makeInbox();
      const harness = yield* makeSystemHarness({ system });
      const command = { ...submission, id: 'cmd_first' } as const;
      expect(yield* harness.push(command)).toBe(1);
      state.access = Effect.succeed(false);
      const error = yield* Effect.flip(
        harness.push({ ...command, ...changed }),
      );
      expect(error.code).toBe('system-harness-command-identity-conflict');
      expect(yield* harness.push(command)).toBe(1);
      expect(state.executions).toBe(1);
    }),
  );

  it.effect(
    'refuses a push that expires during authorization without retaining its outcome',
    () =>
      Effect.gen(function* () {
        const { system, state } = makeInbox();
        const harness = yield* makeSystemHarness({ system });
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<boolean>();
        state.access = Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
        );

        const command = { ...submission, id: 'cmd_expiring' } as const;
        const pending = yield* harness
          .push({ ...command, claims: { ...claims, expiresAt: 1 } })
          .pipe(Effect.forkChild);
        yield* Deferred.await(started);
        yield* TestClock.adjust('1 milli');
        yield* Deferred.succeed(release, true);

        const refused = yield* Fiber.await(pending);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-access-expired' },
        });
        expect(state.executions).toBe(0);
        expect(yield* harness.push(command)).toBe(1);
      }),
  );

  it.effect('rechecks access between session admission and execution', () =>
    Effect.gen(function* () {
      const { system, definition, state } = makeInbox();
      const harness = yield* makeSystemHarness({ system });
      const session = yield* harness.openAggregateSession({
        definition,
        aggregateId: claims.aggregateId,
        claims,
      });

      const admissionChecked = yield* Deferred.make<void>();
      const release = yield* Deferred.make<boolean>();
      state.access = Deferred.succeed(admissionChecked, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      const pending = yield* executeAggregateSessionCommand({
        session,
        contractName: 'append',
        payload: {},
      }).pipe(Effect.forkChild);
      yield* Deferred.await(admissionChecked);
      state.access = Effect.succeed(false);
      yield* Deferred.succeed(release, true);
      expect(yield* Fiber.join(pending)).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'actor-access-denied' },
        finalizedAt: expect.any(Date),
      });

      expect(state.executions).toBe(0);
    }),
  );

  it.effect(
    'denies a fresh push after revocation and permits retry after regrant',
    () =>
      Effect.gen(function* () {
        const { system, state } = makeInbox();
        const harness = yield* makeSystemHarness({ system });
        expect(yield* harness.push({ ...submission, id: 'cmd_prior' })).toBe(1);
        const command = {
          ...submission,
          id: 'cmd_fresh',
          sessionIndex: 2,
          pushIndex: 2,
        } as const;
        state.access = Effect.succeed(false);
        expect((yield* Effect.flip(harness.push(command))).code).toBe(
          'session-access-revoked',
        );
        expect(state.executions).toBe(1);
        state.access = Effect.succeed(true);
        expect(yield* harness.push(command)).toBe(2);
      }),
  );
});

describe('Scheduled Agent harness admission', () => {
  const resource = defineModel({ name: 'letter', abbreviation: 'ltr' });
  const letter = makeModel({
    definition: resource,
    version: 1,
    attributes: {},
    indexes: [],
  });
  const schedule = { model: letter, fields: [], dueAt: () => null } as const;
  const producer = { agentName: 'expiry', agentVersion: 1 } as const;
  const mailbox = { aggregateName: 'mailbox', aggregateVersion: 1 } as const;
  const delivery = { serviceName: 'delivery', serviceVersion: 1 } as const;
  const original = {
    id: 'cmd_expire',
    commandName: 'expire',
    contractVersion: 1,
    payload: { resourceId: 'ltr_one', dueAt: 42 },
  } as const;
  const push = {
    ...producer,
    ...original,
    kind: 'agent',
    pushIndex: 1,
  } as const;
  const forbidden = 'system-harness-command-forbidden';
  const invalid = 'system-harness-command-invalid';
  const badPayload = 'encode-command-payload-failed';
  const badIndex = 'system-harness-agent-producer-index-invalid';

  const setup = Effect.gen(function* () {
    const calls: number[] = [];
    const behavior = {
      version: 1,
      resource,
      result: Schema.Number,
      program: ({ payload }: { payload: { dueAt: number } }) =>
        Effect.sync(() => calls.push(payload.dueAt)),
    } as const;
    const expire = makeContract({
      definition: defineAggregateContract('expire'),
      ...behavior,
    });
    const unscheduled = makeContract({
      definition: defineAggregateContract('unscheduled'),
      ...behavior,
    });
    const { mailbox: inbox, organization } = makeInbox().system.aggregates;
    const { actors, contracts } = inbox.releases[1];
    const first = makeAggregate({
      definition: { name: 'mailbox' },
      version: 1,
      models: { letter, mailboxMessage: mailboxMessageV1 },
      actors,
      contracts: { archive: contracts.archive, expire, unscheduled },
    });
    const second = upgradeAggregate({ version: 2, branchFrom: first });
    const expiry = makeAggregateAgentRelease({
      ...producer,
      ...mailbox,
      commandSchedules: { expire: { ...schedule, contract: expire } },
    });
    const expireDelivery = makeContract({
      definition: defineServiceContract('expire'),
      ...behavior,
    });
    const service = makeService({
      definition: defineService({ name: 'delivery' }),
      version: 1,
      models: { letter },
      contracts: { expire: expireDelivery },
    });
    const deliveryExpiry = makeServiceAgentRelease({
      ...producer,
      ...delivery,
      commandSchedules: { expire: { ...schedule, contract: expireDelivery } },
    });
    const system = makeSystem({
      name: 'inbox',
      aggregates: {
        mailbox: { releases: { 1: first, 2: second }, agents: { expiry } },
        organization,
      },
      services: {
        delivery: {
          releases: { 1: service },
          agents: { expiry: deliveryExpiry },
        },
      },
    });
    const harness = yield* makeSystemHarness({ system });
    return { harness, calls };
  });

  it.effect.each([
    { changed: { agentName: 'other' }, code: forbidden },
    { changed: { agentVersion: 2 }, code: forbidden },
    { changed: { aggregateVersion: 2 }, code: forbidden },
    { changed: { commandName: 'archive' }, code: forbidden },
    { changed: { commandName: 'unscheduled' }, code: forbidden },
    {
      changed: { contractVersion: 2 },
      code: 'contract-payload-version-unsupported',
    },
    { changed: { claims: {} }, code: invalid },
    { changed: { pushIndex: 0 }, code: invalid },
    { changed: { pushIndex: 2 }, code: badIndex },
    {
      changed: { payload: { resourceId: 'other_one', dueAt: 42 } },
      code: badPayload,
    },
    {
      changed: { payload: { resourceId: 'ltr_one', dueAt: 4.2 } },
      code: badPayload,
    },
    {
      changed: { payload: { ...original.payload, extra: true } },
      code: badPayload,
    },
  ])(
    'refuses %j without advancing the Aggregate producer',
    ({ changed, code }) =>
      Effect.gen(function* () {
        const { harness, calls } = yield* setup;
        const command = { ...push, ...mailbox, aggregateId: 'box' };
        const exit = yield* Effect.exit(
          harness.push({ ...command, ...changed }),
        );
        expect(Exit.findErrorOption(exit)).toMatchObject({ value: { code } });
        expect(calls).toEqual([]);
        expect(yield* harness.push(command)).toBe(1);
        expect(calls).toEqual([42]);
      }),
  );

  it.effect(
    'finalizes an Agent model conflict and accepts the next position',
    () =>
      Effect.gen(function* () {
        const issue = makeContract({
          definition: defineServiceContract('issue'),
          version: 1,
          resource,
          operations: { create: letter.operations.create },
          program: ({ payload, operations }) =>
            operations.create({
              resourceId: payload.resourceId,
              attributes: {},
            }),
        });
        const copied: Array<{ resourceId: string; dueAt: number }> = [];
        const copy = makeContract({
          definition: defineServiceContract('copy'),
          version: 1,
          resource,
          operations: { create: letter.operations.create },
          program: ({ payload, operations }) =>
            Effect.gen(function* () {
              copied.push(payload);
              yield* operations.create({
                resourceId: `${payload.resourceId}_copy`,
                attributes: {},
              });
            }),
        });
        const owner = makeService({
          definition: defineService({ name: 'delivery' }),
          version: 1,
          models: { letter },
          contracts: { issue, copy },
        });
        const expiry = makeServiceAgentRelease({
          ...producer,
          ...delivery,
          commandSchedules: {
            issue: { ...schedule, contract: issue },
            copy: {
              contract: copy,
              model: letter,
              fields: [],
              dueAt: ({ row }) => {
                if (row.id === 'ltr_one') return 1;
                if (row.id === 'ltr_two') return 2;
                return null;
              },
            },
          },
        });
        const system = makeSystem({
          name: 'letters',
          aggregates: {},
          services: {
            delivery: { releases: { 1: owner }, agents: { expiry } },
          },
        });
        expect(owner.contracts).not.toHaveProperty('copy');
        expect(expiry.commandSchedules.copy.contract).toBe(copy);
        const harness = yield* makeSystemHarness({ system });
        const command = { ...delivery, ...push, commandName: 'issue' } as const;
        yield* harness.push(command);
        const repeated = {
          ...command,
          id: 'cmd_repeat',
          pushIndex: 2,
        } as const;
        for (let attempt = 0; attempt < 2; attempt++) {
          const failure = yield* Effect.flip(harness.push(repeated));
          expect(failure.code).toBe('operation-unique-conflict');
        }
        yield* harness.push({
          ...command,
          id: 'cmd_next',
          pushIndex: 3,
          payload: { ...command.payload, resourceId: 'ltr_two' },
        });

        // The first scheduled copy conflicts. The same flush must commit the second.
        yield* harness.push({
          ...command,
          id: 'cmd_existing',
          pushIndex: 4,
          payload: { ...command.payload, resourceId: 'ltr_one_copy' },
        });
        yield* TestClock.adjust('10 millis');
        yield* harness.flush();
        const db = makeQueryDbVersion({ models: { letter } });
        expect(
          yield* harness.systemApi.executeServiceQuery({
            ...delivery,
            query: db.findFirst(letter, {
              where: { id: { eq: 'ltr_two_copy' } },
            }),
          }),
        ).toMatchObject({ id: 'ltr_two_copy' });
        yield* harness.flush();
        expect(copied).toEqual([
          { resourceId: 'ltr_one', dueAt: 1 },
          { resourceId: 'ltr_two', dueAt: 2 },
        ]);
      }),
  );

  it.effect('rejects fresh System and Actor calls to scheduled contracts', () =>
    Effect.gen(function* () {
      const { harness, calls } = yield* setup;
      const system = yield* Effect.exit(
        harness.push({
          ...original,
          ...delivery,
          kind: 'system',
          origin: 'system',
        }),
      );
      const actor = yield* Effect.exit(
        harness.push({
          ...original,
          ...binding,
          kind: 'actor',
          origin: 'session',
          nodeId: 'node_first',
          sessionId: 'sesn_first',
          sessionIndex: 1,
          pushIndex: 1,
          aggregateId: 'box',
          claims: {
            identity: { userId: 'bob' },
            claims: {},
            projection: {},
            identityBindings: {},
            aggregateId: 'box',
          },
        }),
      );
      expect(Exit.findErrorOption(system)).toMatchObject({
        value: { code: forbidden },
      });
      expect(Exit.findErrorOption(actor)).toMatchObject({
        value: { code: invalidGrant },
      });
      expect(calls).toEqual([]);
    }),
  );

  it.effect(
    'deduplicates Service retries and orders identical occurrences independently per installation',
    () =>
      Effect.gen(function* () {
        const { harness, calls } = yield* setup;
        const command = { ...push, ...delivery };
        const stale = yield* Effect.exit(
          harness.push({ ...command, agentVersion: 2 }),
        );
        expect(Exit.findErrorOption(stale)).toMatchObject({
          value: { code: forbidden },
        });
        expect(yield* harness.push(command)).toBe(1);
        expect(yield* harness.push(command)).toBe(1);
        const reused = yield* Effect.exit(
          harness.push({ ...command, id: 'cmd_next' }),
        );
        expect(Exit.findErrorOption(reused)).toMatchObject({
          value: { code: badIndex },
        });
        expect(
          yield* harness.push({ ...command, id: 'cmd_next', pushIndex: 2 }),
        ).toBe(2);
        expect(
          yield* harness.push({ ...push, ...mailbox, aggregateId: 'box' }),
        ).toBe(3);
        expect(calls).toEqual([42, 42, 42]);
      }),
  );
});
