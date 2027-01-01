import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import type { ISystemHarnessApplicationApi } from '@zerospin/core/testing/systemHarness/types';
import { primitives } from '@zerospin/shapes';
import { Deferred, Effect, Exit, Fiber, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import { assert, type Equals } from 'tsafe';

import { readCommandIdV1 } from './fixtures/harness/readCommandIdV1.ts';
import { readerV1 } from './fixtures/harness/readerV1.ts';
import { binding, makeInbox } from './fixtures/makeInbox.ts';
import { messageV1 } from './fixtures/messageV1.ts';

const invalidGrant = 'command-admission-grant-invalid';
const facts = { identity: { userId: 'bob' } };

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
          guards: {
            recordAuthor: input =>
              Effect.sync(() => {
                expect(Object.hasOwn(input, 'claims')).toBe(false);
              }),
          },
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

describe('Owner scheduled harness admission', () => {
  const start = makeContract({
    definition: defineServiceContract('start'),
    version: 1,
    payload: {},
    operations: { create: messageV1.operations.create },
    program: ({ operations }) =>
      operations.create({
        resourceId: 'msg_start',
        attributes: { author: 'jobs', body: 'start' },
      }),
  });
  const finish = makeContract({
    definition: defineServiceContract('finish'),
    version: 1,
    payload: { messageId: primitives.id({ abbreviation: 'msg' }) },
    operations: { create: messageV1.operations.create },
    program: ({ operations, payload }) =>
      operations.create({
        resourceId: payload.messageId,
        attributes: { author: 'jobs', body: 'finish' },
      }),
  });

  it.effect(
    'finalizes a scheduled model conflict and drains the next occurrence in the same flush',
    () =>
      Effect.gen(function* () {
        const evaluated: Array<{
          name: string;
          index: number;
          outcome: string;
          schedule?: { key: string; sourceIndex: number };
        }> = [];
        const owner = makeService({
          definition: defineService({ name: 'jobs' }),
          version: 1,
          models: { message: messageV1 },
          contracts: { start },
          scheduledContracts: { finish },
          onEvaluatedCommand: ({ command, scheduleCommand }) =>
            Effect.gen(function* () {
              evaluated.push({
                name: command.commandName,
                index: command.serviceIndex,
                outcome: command.outcome._tag,
                ...('schedule' in command
                  ? { schedule: command.schedule }
                  : {}),
              });
              if (command.commandName !== 'start') return;
              yield* scheduleCommand(finish, {
                key: 'conflict',
                at: command.outcome.finalizedAt.getTime() + 10,
                payload: { messageId: 'msg_start' },
              });
              yield* scheduleCommand(finish, {
                key: 'next',
                at: command.outcome.finalizedAt.getTime() + 11,
                payload: { messageId: 'msg_finish' },
              });
            }),
        });
        const harness = yield* makeSystemHarness({
          system: makeSystem({
            name: 'jobs-test',
            aggregates: {},
            services: {
              jobs: { releases: { 1: owner }, scheduleDispatcher: 1 },
            },
          }),
        });
        const address = {
          serviceName: 'jobs',
          serviceVersion: 1,
          contractVersion: 1,
        } as const;
        const failure = yield* Effect.flip(
          harness.push({
            ...address,
            id: 'cmd_untrusted',
            origin: 'scheduled',
            schedule: { key: 'job', sourceIndex: 1 },
            commandName: 'finish',
            payload: { messageId: 'msg_finish' },
          }),
        );
        expect(failure.code).toBe('system-harness-command-forbidden');
        yield* harness.push({
          ...address,
          id: 'cmd_start',
          origin: 'direct',
          commandName: 'start',
          payload: {},
        });
        yield* TestClock.adjust(9);
        yield* harness.flush();
        expect(evaluated).toEqual([
          { name: 'start', index: 1, outcome: 'Success' },
        ]);
        yield* TestClock.adjust(2);
        yield* harness.flush();
        const expected = [
          { name: 'start', index: 1, outcome: 'Success' },
          {
            name: 'finish',
            index: 2,
            outcome: 'Failure',
            schedule: { key: 'conflict', sourceIndex: 1 },
          },
          {
            name: 'finish',
            index: 3,
            outcome: 'Success',
            schedule: { key: 'next', sourceIndex: 1 },
          },
        ];
        expect(evaluated).toEqual(expected);
        const db = makeQueryDbVersion({ models: { message: messageV1 } });
        expect(
          yield* harness.systemApi.executeServiceQuery({
            ...address,
            query: db.findMany(messageV1),
          }),
        ).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: 'msg_start', body: 'start' }),
            expect.objectContaining({ id: 'msg_finish', body: 'finish' }),
          ]),
        );
        yield* harness.flush();
        expect(evaluated).toEqual(expected);
      }),
  );
});
