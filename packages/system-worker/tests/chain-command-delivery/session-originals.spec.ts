import { describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { sha256 } from '@zerospin/core/utils/sha256';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { finalizeCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommand';
import { readEvaluatedCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand';
import { replayCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/replayCommands/replayCommand';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, afterEach, vi } from 'vitest';

import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { readAdmittedAggregateCommand } from '../../src/AggregateChain/readAdmittedAggregateCommand.ts';
import { readDeliverableAggregateCommand } from '../../src/AggregateChain/readDeliverableAggregateCommand.ts';
import { readReplayPage } from '../../src/AggregateChain/readReplayPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import {
  aggregateVersionArchiveDbConfig,
  nativeAggregateArchiveDbConfig,
} from '../../src/AggregateVersionArchive/aggregateVersionArchiveDbConfig.ts';
import {
  appendEvaluatedCommandsTx,
  appendNativeEvaluatedCommandTx,
} from '../../src/AggregateVersionArchive/appendEvaluatedCommandsTx.ts';
import { readLocalAggregateHistoryCommand } from '../../src/AggregateVersionChain/aggregateHistoryStorage.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { readAggregateMaterializationHead } from '../../src/AggregateVersionRepo/readAggregateMaterializationHead.ts';
import { AggregateProjectionReposLive } from '../../src/repoServices/AggregateProjectionReposLive.ts';
import { directory } from '../declarations/aggregates/directoryV1.ts';

import { memberAccountV1 as first } from './memberAccountV1.ts';
import { memberAccountV2 as second } from './memberAccountV2.ts';
import { guardCalls, member } from './memberV1.ts';
import { memberV2, replayGuard } from './memberV2.ts';
import { program } from './updateV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'session-originals',
  aggregates: {
    directory: { releases: { 1: directory } },
    account: { releases: { 1: first, 2: second } },
  },
  services: {},
});

describe('Native System Archive', () => {
  it.effect('keeps Native System retries in the commands-only Archive', () =>
    Effect.gen(function* () {
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: nativeAggregateArchiveDbConfig,
      });
      const outcome = {
        _tag: 'Success' as const,
        success: null,
        finalizedAt: new Date(1000),
      };
      const command = {
        id: 'cmd_native' as const,
        kind: 'system' as const,
        origin: 'system' as const,
        aggregateName: 'account',
        aggregateVersion: 1,
        aggregateId: 'acc_native',
        aggregateIndex: 1,
        commandName: 'receiveCommand',
        contractVersion: 1,
        payload: '{}',
        dispositionChainHash: 'a'.repeat(64),
        outcome,
        operations: [],
      };
      appendNativeEvaluatedCommandTx(db, command);
      appendNativeEvaluatedCommandTx(db, command);
      expect(
        readLocalAggregateHistoryCommand(nativeAggregateArchiveDbConfig, db, 1),
      ).toEqual(command);
      expect(() =>
        appendNativeEvaluatedCommandTx(db, {
          ...command,
          kind: 'actor',
          actorVersion: 1,
          actorName: 'member',
          origin: 'direct',
          claims: { identity: { userId: 'one' }, claims: {} },
          aggregateIndex: 2,
        }),
      ).toThrow(
        expect.objectContaining({ code: 'native-aggregate-command-invalid' }),
      );
      expect(
        readLocalAggregateHistoryCommand(nativeAggregateArchiveDbConfig, db, 2),
      ).toBeNull();
    }),
  );
});

describe('Aggregate original execution', () => {
  const { managedRuntime } = makeConfig({ system });
  afterAll(() => managedRuntime.dispose());
  afterEach(() => {
    vi.restoreAllMocks();
    replayGuard.mockClear();
  });

  function rpcSuccess<A>(success: A) {
    return {
      result: { _tag: 'Success' as const, success },
      telemetry: emptyTelemetryBatch(),
    };
  }

  // 1. Block on an outage. 2. Recover a lost reply. 3. Deny the next original.
  // 4. Refuse a direct command in the guard. 5. Replay all three on another release.
  it.effect(
    'retries originals in order and skips access checks during committed recovery and replay',
    () =>
      Effect.gen(function* () {
        guardCalls.length = 0;
        const authenticateSource = vi.spyOn(
          member.authentication,
          'authenticate',
        );
        const authenticateReplay = vi.spyOn(
          memberV2.authentication,
          'authenticate',
        );
        const chain = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: aggregateChainDbConfig,
        });
        const key = {
          systemId: 'sys_test',
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'acc_test',
        };
        chain
          .insert(aggregateChainDbConfig.schema.commandProgress)
          .values({
            singleton: 1,
            aggregateName: key.aggregateName,
            admittedThroughIndex: 0,
            finalizedThroughIndex: 0,
            compactedThroughIndex: 0,
          })
          .run();
        const binding = {
          actorName: member.name,
          nodeId: 'node_bob',
          userId: 'bob',
        };
        const input = {
          kind: 'actor',
          aggregateId: key.aggregateId,
          aggregateName: key.aggregateName,
          aggregateVersion: key.aggregateVersion,
          actorName: binding.actorName,
          actorVersion: 1,
          commandName: 'update',
          contractVersion: 1,
          payload: '{}',
        } as const;
        const claims = {
          identity: { userId: binding.userId },
          claims: {},
          expiresAt: 5,
        };
        const session = {
          ...input,
          origin: 'session',
          nodeId: binding.nodeId,
          sessionName: 'web',
          sessionId: 'sesn_web',
          claims: {
            ...claims,
            aggregateId: key.aggregateId,
            identityBindings: {},
            projection: {},
          },
        } as const;
        const [earlier, later, direct] = chain.transaction(
          tx =>
            [
              Effect.runSync(
                appendAggregateCommand(tx, {
                  ...session,
                  sessionIndex: 1,
                  pushIndex: 1,
                }),
              ),
              Effect.runSync(
                appendAggregateCommand(tx, {
                  ...session,
                  sessionIndex: 2,
                  pushIndex: 2,
                }),
              ),
              Effect.runSync(
                appendAggregateCommand(tx, {
                  ...input,
                  origin: 'direct',
                  claims,
                }),
              ),
            ] as const,
        );
        yield* TestClock.adjust(10);
        const provisionRelease = makeProvisionedInMemorySqljsDb({
          dbConfig: makeResourceDbConfig({
            models: first.models,
            otherTables: aggregateVersionRepoDbConfig.tables,
          }),
        });
        const db = yield* provisionRelease;
        const replayThrough = vi.fn(async (_index: number) =>
          rpcSuccess(undefined),
        );
        let role = 'writer';
        const readNamedAggregateApi = vi.fn(async () => rpcSuccess(role));
        Object.assign(env, {
          INSTANCE_ROUTER: { readNamedAggregateApi },
          AGGREGATE_VERSION_CHAIN: {
            getByName: () => ({
              getEvaluatedCommand: async () => rpcSuccess(null),
            }),
          },
        });
        const props = {
          key,
          db,
          replayThrough,
          execution: yield* Semaphore.make(1),
          commitWithRecovery: <A, E, R>(tx: Effect.Effect<A, E, R>) => tx,
        };
        const pending = () =>
          readAdmittedAggregateCommand(
            readDeliverableAggregateCommand(chain)!,
            key,
          );
        // 1. A failed check leaves the first original pending.
        readNamedAggregateApi.mockRejectedValueOnce(
          new Error('directory offline'),
        );
        const command = pending();
        expect(command).toEqual({ ...earlier, outcome: null });
        const attempt = finalizeCommand({ ...props, command });
        expect(yield* Effect.exit(attempt)).toMatchObject({
          _tag: 'Failure',
          cause: {
            reasons: [
              { _tag: 'Fail', error: { code: 'session-access-unavailable' } },
            ],
          },
        });
        expect(replayThrough).toHaveBeenCalledBefore(readNamedAggregateApi);
        expect(readNamedAggregateApi).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({
            aggregateId: key.aggregateId,
            aggregateVersion: 1,
          }),
          'role',
          { userId: binding.userId },
        );
        vi.spyOn(member, 'authorize').mockReturnValueOnce(
          Effect.succeed({ role: '' }),
        );
        expect(
          yield* Effect.exit(finalizeCommand({ ...props, command })),
        ).toMatchObject({
          cause: {
            reasons: [{ error: { code: 'session-access-unavailable' } }],
          },
        });
        expect(program).not.toHaveBeenCalled();
        expect(guardCalls).toEqual([]);
        expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(0);
        expect(pending()).toEqual(command);
        const history = readReplayPage(chain, { afterIndex: 0 }, key);
        expect(yield* history).toEqual({ rows: [], lastIndex: 0 });

        // 2. Lose the committed reply before AggregateChain stores the outcome.
        const committed = yield* finalizeCommand({
          ...props,
          command,
          commitWithRecovery: <A, E, R>(tx: Effect.Effect<A, E, R>) =>
            Effect.sync(() => {
              role = 'removed';
            }).pipe(Effect.andThen(tx)),
        });
        expect(committed.outcome).toEqual({
          _tag: 'Success',
          success: null,
          finalizedAt: new Date(10),
        });
        expect(guardCalls).toEqual([
          {
            role: 'writer',
            keys: [
              'access',
              'aggregateId',
              'claims',
              'db',
              'failures',
              'identity',
              'payload',
            ],
          },
        ]);
        expect(committed.actorAccess).toEqual({
          _tag: 'Authorized',
          access: { role: 'writer' },
        });
        expect(
          db.select().from(first.models.receivedCommand.drizzleSchema).all(),
        ).toMatchObject([{ commandId: committed.id }]);
        yield* TestClock.adjust(100);
        const recovered = yield* finalizeCommand({
          ...props,
          command: pending(),
        });
        expect(recovered).toEqual(committed);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(2);
        expect(program).toHaveBeenCalledTimes(1);
        expect(() =>
          recordOriginalCommandOutcomeTx(
            chain,
            [1],
            [{ ...recovered, actorAccess: { _tag: 'ActorAccessDenied' } }],
            key,
          ),
        ).toThrow('aggregate-original-output-invalid');
        expect(pending()).toEqual(command);
        recordOriginalCommandOutcomeTx(chain, [1], [recovered], key);
        expect(() =>
          recordOriginalCommandOutcomeTx(
            chain,
            [1],
            [
              {
                ...recovered,
                actorAccess: { _tag: 'Authorized', access: { role: 'reader' } },
              },
            ],
            key,
          ),
        ).toThrow('aggregate-original-output-mismatch');

        // 3. Interrupt after authorization but before the next transaction commits.
        role = 'writer';
        const interrupted = yield* Effect.exit(
          finalizeCommand({
            ...props,
            command: pending(),
            commitWithRecovery: () => Effect.interrupt,
          }),
        );
        if (interrupted._tag === 'Success') {
          expect.fail('Expected an interrupted commit');
        }
        expect(
          Cause.hasInterruptsOnly(interrupted.cause),
          Cause.pretty(interrupted.cause),
        ).toBe(true);
        expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(1);
        role = 'removed';
        const denied = yield* finalizeCommand({ ...props, command: pending() });
        expect(denied).toMatchObject({
          actorAccess: { _tag: 'ActorAccessDenied' },
          operations: [],
          outcome: {
            _tag: 'Failure',
            failure: { code: 'actor-access-denied' },
          },
        });
        expect(program).toHaveBeenCalledTimes(1);
        recordOriginalCommandOutcomeTx(chain, [2], [denied], key);

        expect(readNamedAggregateApi).toHaveBeenCalledTimes(4);
        expect(replayThrough.mock.calls).toEqual([[0], [0], [0], [1], [1]]);

        // 4. A guard refusal still saves the facts used to evaluate the command.
        role = 'reader';
        const refused = yield* finalizeCommand({
          ...props,
          command: pending(),
        });
        expect(refused).toMatchObject({
          actorAccess: { _tag: 'Authorized', access: { role: 'reader' } },
          operations: [],
          outcome: {
            _tag: 'Failure',
            failure: { code: 'aggregate-guard-failed' },
          },
          dispositionChainHash: sha256(
            JSON.stringify([
              denied.dispositionChainHash,
              3,
              direct.id,
              'Failure',
            ]),
          ),
        });
        recordOriginalCommandOutcomeTx(chain, [3], [refused], key);
        expect(readDeliverableAggregateCommand(chain)).toBeUndefined();

        // 5. Replay respects the recorded decision without a fresh check.
        role = 'removed';
        const { rows } = yield* history;
        expect(rows.map(({ row }) => row)).toEqual([
          {
            ...earlier,
            outcome: committed.outcome,
            actorAccess: committed.actorAccess,
          },
          {
            ...later,
            outcome: denied.outcome,
            actorAccess: denied.actorAccess,
          },
          {
            ...direct,
            outcome: refused.outcome,
            actorAccess: refused.actorAccess,
          },
        ]);
        const parallel = yield* provisionRelease;
        const replayKey = { ...key, aggregateVersion: 2 };
        const outputs = [];
        for (const { row } of rows) {
          yield* replayCommand({
            ...props,
            db: parallel,
            key: replayKey,
            command: row,
            source: 'pull',
          });
          const evaluated = yield* readEvaluatedCommand({
            db: parallel,
            key: replayKey,
            aggregateIndex: row.aggregateIndex,
            command: row,
          });
          expect(evaluated.actorAccess).toEqual(row.actorAccess);
          outputs.push(evaluated);
        }
        expect(outputs.map(output => output.outcome)).toEqual([
          committed.outcome,
          denied.outcome,
          { ...committed.outcome, finalizedAt: refused.outcome.finalizedAt },
        ]);
        expect(outputs[1]!.operations).toEqual([]);
        const replayed = parallel
          .select()
          .from(second.models.receivedCommand.drizzleSchema)
          .all();
        expect(replayed).toHaveLength(2);
        expect(replayed).toEqual(
          expect.arrayContaining(
            [earlier.id, direct.id].map(commandId =>
              expect.objectContaining({ commandId }),
            ),
          ),
        );
        expect(authenticateSource).not.toHaveBeenCalled();
        expect(authenticateReplay).not.toHaveBeenCalled();
        expect(replayGuard.mock.calls).toEqual([
          [claims.identity, claims.claims, 'writer'],
          [claims.identity, claims.claims, 'reader'],
        ]);
        // A second delivery cannot substitute permission for a saved denial.
        expect(
          yield* Effect.exit(
            replayCommand({
              ...props,
              db: parallel,
              key: replayKey,
              command: {
                ...rows[1]!.row,
                actorAccess: { _tag: 'Authorized', access: { role: 'writer' } },
              },
              source: 'pull',
            }),
          ),
        ).toMatchObject({
          cause: {
            reasons: [
              { error: { code: 'aggregate-command-identity-mismatch' } },
            ],
          },
        });
        expect(
          yield* readEvaluatedCommand({
            db: parallel,
            key: replayKey,
            aggregateIndex: 2,
            command: rows[1]!.row,
          }),
        ).toEqual(outputs[1]);
        expect(readAggregateMaterializationHead(parallel).aggregateIndex).toBe(
          3,
        );
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        // Once publication is acknowledged, recovery must use the immutable archive.
        const archive = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: aggregateVersionArchiveDbConfig,
        });
        yield* appendEvaluatedCommandsTx(archive, {
          aggregateVersion: committed.aggregateVersion,
          firstAggregateIndex: 1,
          commands: [committed, denied, refused],
        });
        db.delete(
          aggregateVersionRepoDbConfig.schema.aggregateVersionChainOutbox,
        ).run();
        Object.assign(env, {
          AGGREGATE_VERSION_CHAIN: {
            getByName: () => ({
              getEvaluatedCommand: async ({
                aggregateIndex,
              }: {
                aggregateIndex: number;
              }) =>
                rpcSuccess(
                  readLocalAggregateHistoryCommand(
                    aggregateVersionArchiveDbConfig,
                    archive,
                    aggregateIndex,
                  ),
                ),
            }),
          },
        });
        expect(yield* finalizeCommand({ ...props, command })).toEqual(
          committed,
        );
        expect(
          yield* finalizeCommand({
            ...props,
            command: { ...later, outcome: null },
          }),
        ).toEqual(denied);
        expect(
          yield* finalizeCommand({
            ...props,
            command: { ...direct, outcome: null },
          }),
        ).toEqual(refused);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        expect(program).toHaveBeenCalledTimes(3);
        expect(guardCalls.map(({ role }) => role)).toEqual([
          'writer',
          'reader',
        ]);
      }).pipe(
        Effect.provide([
          Layer.effectContext(managedRuntime.contextEffect),
          AggregateProjectionReposLive,
        ]),
      ),
  );
});
