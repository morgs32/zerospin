import { expect, it } from '@effect/vitest';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import type { ISystemHarnessApplicationApi } from '@zerospin/core/testing/systemHarness/types';
import { CuidFactory } from '@zerospin/shapes';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

it.effect('exposes distinct command IDs to concurrent Service extensions', () =>
  Effect.gen(function* () {
    const commandIds: string[] = [];
    const commandKinds: string[] = [];
    const readCommandId = makeServiceContractRelease(
      defineServiceContract('readCommandId'),
      {
        version: 1,
        payload: {},
        result: Schema.String,
        program: () => Effect.succeed('executed'),
      },
    );
    const extension = makeServiceContractExtension(readCommandId, {
      models: {},
      operations: {},
      program: ({ commandId, kind }) =>
        Effect.sync(() => {
          commandIds.push(commandId);
          commandKinds.push(kind);
        }),
    });
    const release = makeServiceRelease(defineService({ name: 'orders' }), {
      version: 1,
      models: {},
      system: { readCommandId },
      extensions: { readCommandId: extension },
    });
    const boundApi = yield* Deferred.make<ISystemHarnessApplicationApi>();
    yield* makeSystemHarness({
      system: makeSystem({
        name: 'shop',
        aggregates: {},
        services: { orders: { releases: { 1: release } } },
      }),
      layer: api => Layer.effectDiscard(Deferred.succeed(boundApi, api)),
    });
    const api = yield* Deferred.await(boundApi);
    const invocation = api.executeServiceCommand(release, {
      contractName: 'readCommandId',
      payload: {},
    });
    const outcomes = yield* Effect.all([invocation, invocation], {
      concurrency: 2,
    });
    const ids = outcomes.map(({ result }) => {
      if (result._tag === 'Failure') expect.fail(result.failure.message);
      expect(result.success).toBe('executed');
      return result.success;
    });
    expect(ids).toHaveLength(2);
    expect(commandIds).toHaveLength(2);
    expect(new Set(commandIds).size).toBe(2);
    expect(
      commandIds.every(id => /^cmd_orders_[0-9a-f]{8}-[0-9a-f]{4}-7/u.test(id)),
    ).toBe(true);
    expect(new Set(commandKinds)).toEqual(new Set(['system']));
  }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('test'))),
);

// 1. Commit a direct Actor command. 2. Revoke while a session admission is
// returning. 3. Recover the committed result and refuse a fresh direct push.
it.effect('rechecks Aggregate Actor access for each uncommitted original', () =>
  Effect.gen(function* () {
    let access: Effect.Effect<void, SessionAccessDenied> = Effect.void;
    let executions = 0;
    const append = makeAggregateContractRelease(
      defineAggregateContract('append'),
      {
        version: 1,
        payload: {},
        result: Schema.Number,
        program: () => Effect.sync(() => ++executions),
      },
    );
    const web = makeAggregateActorRelease(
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
        sessionAccess: { check: () => access },
      },
    );
    const mailbox = makeAggregateRelease(
      { name: 'mailbox' },
      {
        version: 1,
        actors: { web },
      },
    );
    const system = makeSystem({
      name: 'inbox',
      aggregates: { mailbox: { releases: { 1: mailbox } } },
    });
    const harness = yield* makeSystemHarness({ system });
    const binding = {
      aggregateName: 'mailbox',
      aggregateVersion: 1,
      actorName: 'web',
      actorVersion: 1,
      sessionName: 'inbox',
    } as const;
    const claims = { userId: 'bob', aggregateId: 'box' };
    const session = yield* harness.openAggregateSession({
      definition: makeAggregateSessionDefinition<typeof system>()({
        ...binding,
        systemName: 'inbox',
        contracts: { append },
        models: {},
      }),
      aggregateId: claims.aggregateId,
      claims,
    });
    // 1. A committed result remains available after access changes.
    const command = {
      ...binding,
      aggregateId: claims.aggregateId,
      claims,
      kind: 'actor',
      commandName: 'append',
      contractVersion: 1,
      payload: {},
      id: 'cmd_first',
      nodeId: 'node_first',
      pushIndex: 1,
    } as const;
    expect(yield* harness.push(command)).toBe(1);

    // 2. This check succeeds, but the next one must refuse execution.
    const admissionChecked = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    access = Deferred.succeed(admissionChecked, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    );
    const pending = yield* executeAggregateSessionCommand({
      session,
      contractName: 'append',
      payload: {},
    }).pipe(Effect.forkChild);
    yield* Deferred.await(admissionChecked);
    access = Effect.fail(new SessionAccessDenied());
    yield* Deferred.succeed(release, undefined);
    expect((yield* Fiber.join(pending)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-access-revoked' },
    });

    // 3. Only the exact retry may return the earlier result.
    expect(yield* harness.push(command)).toBe(1);
    const denied = yield* Effect.exit(
      harness.push({ ...command, id: 'cmd_second', pushIndex: 2 }),
    );
    expect(denied).toMatchObject({
      _tag: 'Failure',
      cause: {
        reasons: [{ _tag: 'Fail', error: { code: 'session-access-revoked' } }],
      },
    });
    // Malformed claims must fail before the policy can return its denial.
    const invalid = yield* Effect.exit(
      harness.push({
        ...command,
        id: 'cmd_invalid',
        pushIndex: 2,
        claims: { ...claims, unexpected: true },
      }),
    );
    expect(invalid).toMatchObject({
      _tag: 'Failure',
      cause: {
        reasons: [
          { _tag: 'Fail', error: { code: 'command-claims-unsupported' } },
        ],
      },
    });
    expect(executions).toBe(1);
  }),
);
