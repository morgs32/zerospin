import { describe, expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { buildCommandContinuation } from '@zerospin/core/contracts/buildCommandContinuation';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { prepareCommandOperation } from '@zerospin/core/contracts/prepareCommandOperation';
import { makeOwnerReleaseLayerProvider } from '@zerospin/core/execution/provideReleaseLayer';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { IQueuedHarnessWork } from '@zerospin/core/testing/systemHarness/executionTypes';
import { makeHarnessExecutor } from '@zerospin/core/testing/systemHarness/makeHarnessExecutor';
import { makeHarnessStores } from '@zerospin/core/testing/systemHarness/makeHarnessStores';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { makeHarnessAgents } from '@zerospin/core/testing/systemHarness/reconcileHarnessAgents';
import {
  ContractError,
  makeZerospinError,
  matchZerospinErrorCode,
} from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

describe('Aggregate operation inventory', () => {
  const aggregate = defineAggregate({ name: 'sender' });
  const service = defineService({ name: 'destination' });
  const receive = makeContract({
    definition: defineServiceContract('receive'),
    version: 1,
    payload: { label: primitives.text() },
    result: Schema.NullOr(Schema.NumberFromString),
    failures: { closed: ContractError.schema({ code: 'destination-closed' }) },
    guard: ({ payload, failures }) =>
      payload.label === 'closed'
        ? Effect.fail(failures.closed.make())
        : Effect.void,
    program: ({ payload }) =>
      Effect.succeed(payload.label === 'empty' ? null : 12),
  });
  const settlement = makeModel({
    definition: defineModel({ name: 'settlement', abbreviation: 'stlm' }),
    version: 1,
    attributes: {
      label: primitives.text(),
      commandId: primitives.id({ abbreviation: 'cmd' }),
    },
    indexes: [],
  });
  const followUp = makeContinuation({
    definition: defineAggregateContract('followUp'),
    version: 1,
    continues: receive,
    models: {},
    operations: { create: settlement.operations.create },
    program: ({ commandId, payload, outcome, operations }) => {
      const decision =
        outcome._tag === 'Failure'
          ? matchZerospinErrorCode({
              failure: outcome.failure,
              onMatch: { 'destination-closed': () => 'closed' },
              onUnknown: () => 'unexpected',
            })
          : outcome._tag === 'Success'
            ? outcome.success === null
              ? 'null'
              : outcome.success.toFixed()
            : outcome._tag;
      return operations
        .create({
          resourceId: 'stlm_response',
          attributes: { label: payload.label + ':' + decision, commandId },
        })
        .pipe(Effect.withSpan('followUp.program'));
    },
  });
  const send = makeContract({
    definition: defineAggregateContract('send'),
    version: 1,
    payload: receive.payload,
    failures: { blocked: ContractError.schema({ code: 'send-blocked' }) },
    guard: ({ payload, failures }) =>
      payload.label === 'blocked'
        ? Effect.fail(failures.blocked.make())
        : Effect.void,
  });
  const extension = makeAggregateContractExtension(send, {
    models: {},
    operations: {
      receive: makeCommandOperation({
        destination: { service, version: 1 },
        contract: receive,
        continuation: followUp,
      }),
    },
    program: ({ payload, operations }) => operations.receive({ payload }),
  });
  const models = { settlement };
  const db = makeQueryDbVersion({ models });
  const sender = {
    version: 1,
    models,
    extensions: { send: extension },
    actors: {
      system: makeActor({
        definition: defineAggregateActor({ name: 'system' }),
        version: 1,
        db,
        selections: { settlement: db.findMany(settlement) },
        contracts: { send },
      }),
    },
  } as const;
  const destination = makeService({
    definition: service,
    version: 1,
    models: {},
    actors: {
      system: makeActor({
        definition: defineServiceActor({ name: 'system' }),
        version: 1,
        db: makeQueryDbVersion({ models: {} }),
        selections: {},
        contracts: { receive },
      }),
    },
  });
  const origin = makeAggregate({
    definition: aggregate,
    ...sender,
    contracts: { send },
  });
  const services = { destination: { releases: { 1: destination } } };
  const address = {
    aggregateName: 'sender',
    aggregateVersion: 1,
    aggregateId: 'one',
  } as const;
  const read = { ...address, query: db.findMany(settlement) };

  it('registers only the operation’s exact private continuation', () => {
    expect(origin.contracts).not.toHaveProperty('followUp');
    expect(origin.actors.system.contracts).toEqual({ send });
    expect(() =>
      Reflect.apply(makeAggregate, undefined, [
        { definition: aggregate, ...sender, contracts: { followUp } },
      ]),
    ).toThrow(/explicit invocation grant/);
  });

  it.effect(
    'carries a proven refusal without a destination identity or execution time',
    () =>
      Effect.gen(function* () {
        const payload = { label: 'refused' };
        const recorded = yield* prepareCommandOperation({
          sourceRelease: origin,
          declaration: { commandName: 'send', extension: true },
          operation: yield* extension.operations.receive.make({ payload }),
        });
        const outcome = { _tag: 'AdmissionRefused' } as const;
        const continuation = yield* buildCommandContinuation(origin, {
          recorded,
          outcome,
        });
        expect(continuation).toEqual({
          commandName: 'followUp',
          contractVersion: 1,
          payload: JSON.stringify({ payload, outcome }),
        });
      }),
  );

  it.effect.each([
    { label: 'accepted', decision: '12' },
    { label: 'empty', decision: 'null' },
    { label: 'closed', decision: 'closed' },
  ])(
    'continues $label once from the frozen original command',
    ({ label, decision }) =>
      Effect.gen(function* () {
        const system = makeSystem({
          name: 'operation-inventory',
          aggregates: { sender: { releases: { 1: origin } } },
          services,
        });
        const harness = yield* makeSystemHarness({ system });
        const payload = { label };
        yield* harness.push({
          ...address,
          kind: 'actor',
          origin: 'system',
          actorName: 'system',
          actorVersion: 1,
          id: 'cmd_send',
          commandName: 'send',
          contractVersion: 1,
          payload,
        });
        payload.label = 'changed';
        expect(yield* harness.systemApi.executeAggregateQuery(read)).toEqual(
          [],
        );
        yield* harness.flush();
        yield* harness.flush();
        expect(
          yield* harness.systemApi.executeAggregateQuery(read),
        ).toMatchObject([
          { id: 'stlm_response', label: label + ':' + decision },
        ]);
      }),
  );

  // 1. Hold the original destination outcome before the local write.
  // 2. Reject substitutions while the continuation ID is reserved.
  // 3. Retry the exact command and verify one local effect.
  it.effect(
    'preserves a held ordinary continuation and its exact operation',
    () =>
      Effect.gen(function* () {
        const system = makeSystem({
          name: 'operation-inventory',
          aggregates: { sender: { releases: { 1: origin } } },
          services,
        });
        const queue: IQueuedHarnessWork[] = [];
        const stores = yield* makeHarnessStores({ system, queue });
        const store = yield* stores.forAggregate(address);
        let hold = true;
        const countExecution = vi.fn((name: string) =>
          hold && name === 'followUp'
            ? Effect.fail(makeZerospinError('system-harness-work-limit'))
            : Effect.void,
        );
        const executor = makeHarnessExecutor({
          system,
          stores,
          queue,
          agents: yield* makeHarnessAgents(system),
          readAggregateApi: () => Effect.die('Unexpected Aggregate read'),
          countExecution,
          provideReleaseLayer: makeOwnerReleaseLayerProvider(
            yield* Effect.scope,
          ),
        });

        // 1 — The destination finalized, but the continuation has no position yet.
        yield* executor.execute({
          ...address,
          kind: 'actor',
          origin: 'system',
          actorName: 'system',
          actorVersion: 1,
          id: 'cmd_send',
          commandName: 'send',
          contractVersion: 1,
          payload: { label: 'accepted' },
        });
        const work = queue[0];
        if (work?.kind !== 'command') {
          expect.fail('Expected a recorded operation');
        }
        const stopped = yield* Effect.exit(executor.executeRecorded(work));
        expect(Exit.findErrorOption(stopped)).toMatchObject({
          value: { code: 'system-harness-work-limit' },
        });
        const held = executor.pendingContinuation(work);
        if (held?.origin !== 'command') {
          expect.fail('Expected the settled command');
        }
        expect(held).toMatchObject({
          sourceIndex: 1,
          operationIndex: 0,
          declaration: {
            commandName: 'send',
            extension: true,
            operationKey: 'receive',
          },
        });
        expect(held).not.toHaveProperty('parentCommandId');
        expect(JSON.parse(held.payload)).toMatchObject({
          payload: { label: 'accepted' },
          outcome: { _tag: 'Success', success: '12' },
        });

        // 2 — A different recorded operation cannot use the held ID or a new one.
        hold = false;
        const changes = [
          {
            field: 'outcome',
            changed: {
              payload: JSON.stringify({
                payload: { label: 'accepted' },
                outcome: { _tag: 'AdmissionRefused' },
              }),
            },
          },
          { field: 'sourceIndex', changed: { sourceIndex: 2 } },
          { field: 'operationIndex', changed: { operationIndex: 1 } },
          {
            field: 'declaration',
            changed: {
              declaration: { ...held.declaration, operationKey: 'other' },
            },
          },
          { field: 'id', changed: { id: 'cmd_forged' as const } },
        ];
        for (const { field, changed } of changes) {
          const forged = yield* Effect.exit(
            executor.executeContinuation({
              store,
              continuation: { ...held, ...changed },
            }),
          );
          expect(Exit.findErrorOption(forged), field).toMatchObject({
            value: { code: 'system-harness-command-forbidden' },
          });
        }
        expect(store.db.select().from(settlement.drizzleSchema).all()).toEqual(
          [],
        );
        expect(queue).toHaveLength(1);
        expect(executor.pendingContinuation(work)).toEqual(held);

        // 3 — Recovery uses the original ID and does not repeat the destination.
        const result = yield* executor.executeRecorded(work);
        expect(result?.command).toEqual({ ...address, ...held });
        expect(result?.outcome._tag).toBe('Success');
        expect(yield* executor.executeRecorded(work)).toEqual(result);
        expect(
          store.db.select().from(settlement.drizzleSchema).all(),
        ).toMatchObject([
          { id: 'stlm_response', label: 'accepted:12', commandId: held.id },
        ]);
        expect(countExecution.mock.calls.flat()).toEqual([
          'send',
          'receive',
          'followUp',
          'followUp',
        ]);
      }).pipe(
        Effect.scoped,
        Effect.provideContext(Context.makeUnsafe<unknown>(new Map())),
      ),
  );

  it.effect(
    'a Session guard refusal before recording work creates no continuation',
    () =>
      Effect.gen(function* () {
        const member = makeActor({
          definition: defineAggregateActor({ name: 'member' }),
          version: 1,
          db,
          selections: {},
          exposedModels: {},
          session: {},
          authentication: {
            identity: makeIdentity({ userId: primitives.text() }),
            credentialsSchema: Schema.String,
            authenticate: ({ credentials }) =>
              Effect.succeed({ identity: { userId: credentials }, claims: {} }),
          },
          contracts: { send },
        });
        const release = makeAggregate({
          definition: aggregate,
          ...sender,
          actors: { member },
        });
        const harness = yield* makeSystemHarness({
          system: makeSystem({
            name: 'operation-inventory',
            aggregates: { sender: { releases: { 1: release } } },
            services,
          }),
        });
        const failure = yield* Effect.flip(
          harness.push({
            ...address,
            kind: 'actor',
            origin: 'session',
            actorName: 'member',
            actorVersion: 1,
            id: 'cmd_blocked',
            commandName: 'send',
            contractVersion: 1,
            payload: { label: 'blocked' },
            sessionName: 'member',
            nodeId: 'node_one',
            sessionId: 'sesn_one',
            sessionIndex: 1,
            pushIndex: 1,
            claims: {
              aggregateId: 'one',
              identity: { userId: 'alice' },
              claims: {},
              projection: {},
              identityBindings: {},
            },
          }),
        );
        expect(failure).toMatchObject({ code: 'send-blocked' });
        yield* harness.flush();
        expect(yield* harness.systemApi.executeAggregateQuery(read)).toEqual(
          [],
        );
      }),
  );

  it('retains the withdrawn continuation for replay and rejects a rewritten binding', () => {
    const deprecated = upgradeActor({
      from: origin.actors.system,
      deprecated: { contracts: { send } },
    });
    const successor = upgradeAggregate({
      version: 2,
      branchFrom: origin,
      extensions: { send: null },
      contracts: { send: null },
      actors: {
        system: upgradeActor({
          from: deprecated,
          deprecated: { contracts: { send: null } },
        }),
      },
    });
    const spec = makeSystemSpec({
      system: makeSystem({
        name: 'operation-inventory',
        aggregates: { sender: { releases: { 1: origin, 2: successor } } },
        services,
      }),
    });
    expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
    expect(successor.contracts).not.toHaveProperty('followUp');
    expect(spec.aggregates.sender!.releases[2]!.contracts).toEqual({
      followUp: 1,
    });

    const continuationBinding =
      spec.aggregates.sender!.contractVersions.followUp![1]!.continues!;
    Reflect.set(continuationBinding, 'contractName', 'other');
    expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
      'Operation continuation must match its exact source and release inventory',
    );
  });
});
