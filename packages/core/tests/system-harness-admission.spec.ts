import { describe, expect, it } from '@effect/vitest';
import { makeAgentCommandRef } from '@zerospin/core/agent/makeAgentCommandRef';
import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { executeAggregateSessionCommand } from '@zerospin/core/testing/systemHarness/harnessAggregateSession';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import type { ISystemHarnessApplicationApi } from '@zerospin/core/testing/systemHarness/types';
import { Deferred, Effect, Fiber, Layer, Schema } from 'effect';

import { binding, makeInbox } from './fixtures/makeInbox.ts';

describe('Service harness admission', () => {
  const orders = defineService({ name: 'orders' });
  const setup = Effect.gen(function* () {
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
    const props = {
      version: 1,
      models: {},
      system: { readCommandId },
      extensions: { readCommandId: extension },
    } as const;
    const release = makeServiceRelease(orders, props);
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
    return { props, release, api, commandIds, commandKinds };
  });
  const input = { contractName: 'readCommandId', payload: {} } as const;
  it.effect('refuses a lookalike release before the extension runs', () =>
    Effect.gen(function* () {
      const { api, props, commandIds } = yield* setup;
      const other = makeServiceRelease(orders, props);
      const error = yield* Effect.flip(api.executeServiceCommand(other, input));
      expect(error.code).toBe('system-harness-owner-unregistered');
      expect(commandIds).toEqual([]);
    }),
  );
  it.effect(
    'exposes distinct command IDs to concurrent Service extensions',
    () =>
      Effect.gen(function* () {
        const { api, release, commandIds, commandKinds } = yield* setup;
        const invocation = api.executeServiceCommand(release, input);
        const outcomes = yield* Effect.all([invocation, invocation], {
          concurrency: 2,
        });

        const success = { _tag: 'Success', success: 'executed' };
        expect(outcomes.map(({ result }) => result)).toEqual([
          success,
          success,
        ]);
        const id = expect.stringMatching(
          /^cmd_orders_[0-9a-f]{8}-[0-9a-f]{4}-7/u,
        );
        expect(commandIds).toEqual([id, id]);
        expect(new Set(commandIds).size).toBe(2);
        expect(commandKinds).toEqual(['system', 'system']);
      }),
  );
});

describe('Aggregate harness admission', () => {
  const claims = { userId: 'bob', aggregateId: 'box' };

  const submission = {
    ...binding,
    aggregateId: claims.aggregateId,
    claims,
    kind: 'actor',
    commandName: 'append',
    contractVersion: 1,
    payload: {},
    nodeId: 'node_first',
    pushIndex: 1,
  } as const;

  const forbidden = 'system-harness-command-forbidden';
  const unregistered = 'system-harness-owner-unregistered';
  const invalidClaims = 'command-claims-unsupported';
  const invalid = 'system-harness-command-invalid';
  it.effect.each([
    { changed: { aggregateName: 'other' }, code: unregistered },
    { changed: { aggregateVersion: 2 }, code: unregistered },
    { changed: { aggregateId: '' }, code: unregistered },
    { changed: { actorName: 'other' }, code: forbidden },
    { changed: { actorVersion: 2 }, code: forbidden },
    { changed: { commandName: 'archive' }, code: forbidden },
    {
      changed: { commandName: 'other' },
      code: 'system-harness-contract-unregistered',
    },
    {
      changed: { contractVersion: 2 },
      code: 'contract-payload-version-unsupported',
    },
    {
      changed: { claims: { ...claims, unexpected: true } },
      code: invalidClaims,
    },
    { changed: { claims: { ...claims, userId: '' } }, code: invalidClaims },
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
    { agentName: 'other' },
    { agentVersion: 2 },
    { aggregateVersion: 2 },
    { commandName: 'archive' },
  ])('denies an Agent push with %j', changed =>
    Effect.gen(function* () {
      const { system, state } = makeInbox();
      const { mailbox, organization } = system.aggregates;
      const first = mailbox.releases[1];
      const { actors, system: grants } = first;
      const second = makeAggregateRelease(
        { name: 'mailbox' },
        { version: 2, branchFrom: first, actors, system: grants },
      );
      const append = makeAgentCommandRef<typeof first.contracts.append>(
        'append',
        1,
      );
      const agent = {
        agentName: 'writer',
        agentVersion: 1,
        aggregateName: 'mailbox',
        aggregateVersion: 1,
      } as const;
      const writer = makeAggregateAgentRelease({
        ...agent,
        db: actors.web.db,
        selections: {},
        contracts: { append },
      });
      const owner = { releases: { 1: first, 2: second }, agents: { writer } };
      const inbox = makeSystem({
        name: 'inbox',
        aggregates: { mailbox: owner, organization },
      });
      const harness = yield* makeSystemHarness({ system: inbox });
      const command = {
        ...agent,
        aggregateId: 'box',
        kind: 'agent',
        id: 'cmd_agent',
        pushIndex: 1,
        commandName: 'append',
        contractVersion: 1,
        payload: {},
      } as const;
      const error = yield* Effect.flip(
        harness.push({ ...command, ...changed }),
      );
      expect(error.code).toBe(forbidden);
      expect(state.executions).toBe(0);
      expect(yield* harness.push(command)).toBe(1);
    }),
  );

  it.effect.each([
    { nodeId: 'node_other' },
    { pushIndex: 2 },
    { sessionName: 'other' },
    { claims: { ...claims, userId: 'other' } },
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
      expect((yield* Fiber.join(pending)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-access-revoked' },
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
