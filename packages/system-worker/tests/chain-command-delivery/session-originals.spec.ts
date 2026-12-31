import { assert, describe, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import type { IDb } from '@zerospin/core/drizzle/types';
import { prefixId } from '@zerospin/core/models/prefixId';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { sha256 } from '@zerospin/core/utils/sha256';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { finalizeCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommand';
import { initializeAggregatePredecessor } from '@zerospin/owner-release-worker/AggregateVersionRepo/initializeAggregatePredecessor';
import { readEvaluatedCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/readEvaluatedCommand/readEvaluatedCommand';
import { replayCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/replayCommands/replayCommand';
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, afterEach, vi } from 'vitest';

import { admitFromAggregateNode } from '../../src/AggregateChain/admitFromAggregateNode/admitFromAggregateNode.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { compactAggregateHistory } from '../../src/AggregateChain/compactAggregateHistory.ts';
import { executeCommand } from '../../src/AggregateChain/executeCommand/executeCommand.ts';
import { readAdmittedAggregateCommand } from '../../src/AggregateChain/readAdmittedAggregateCommand.ts';
import { readAggregateCommand } from '../../src/AggregateChain/readAggregateCommand.ts';
import { readDeliverableAggregateCommand } from '../../src/AggregateChain/readDeliverableAggregateCommand.ts';
import { readReplayPage } from '../../src/AggregateChain/readReplayPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import { registerAggregateNodeTx } from '../../src/AggregateChain/registerAggregateNodeTx.ts';
import {
  aggregateVersionArchiveDbConfig,
  nativeAggregateArchiveDbConfig,
} from '../../src/AggregateVersionArchive/aggregateVersionArchiveDbConfig.ts';
import {
  appendEvaluatedCommandsTx,
  appendNativeEvaluatedCommandTx,
} from '../../src/AggregateVersionArchive/appendEvaluatedCommandsTx.ts';
import {
  readLocalAggregateHistoryCommand,
  readLocalAggregateHistoryPage,
} from '../../src/AggregateVersionChain/aggregateHistoryStorage.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { readAggregateMaterializationHead } from '../../src/AggregateVersionRepo/readAggregateMaterializationHead.ts';
import { AggregateProjectionReposLive } from '../../src/repoServices/AggregateProjectionReposLive.ts';
import { configureAuthoredWorker } from '../../src/workerConfiguration/workerConfiguration.ts';
import { directory } from '../declarations/aggregates/directoryV1.ts';
import { organizationV1 } from '../declarations/models/organizationV1.ts';
import { repositoryV1 } from '../declarations/models/repositoryV1.ts';

import { accountV1 as transferAccountV1 } from './actor-selections/accountV1.ts';
import { memberAccountV1 as first } from './memberAccountV1.ts';
import { memberAccountV2 as second } from './memberAccountV2.ts';
import { memberAccountV3 as third } from './memberAccountV3.ts';
import { guardCalls, member } from './memberV1.ts';
import { memberV2, replayGuard } from './memberV2.ts';
import { replayGuardV3 } from './memberV3.ts';
import { transferAccountV2 } from './transferAccountV2.ts';
import { program } from './updateV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const system = makeSystem({
  name: 'session-originals',
  aggregates: {
    directory: { releases: { 1: directory } },
    account: { releases: { 1: first, 2: second, 3: third } },
  },
  services: {},
});

function rpcSuccess<A>(success: A) {
  return {
    result: { _tag: 'Success' as const, success },
    telemetry: emptyTelemetryBatch(),
  };
}

const provisionAggregateChain = Effect.fn('provisionAggregateChain')(function* (
  aggregateName: string,
) {
  const chain = yield* makeProvisionedInMemorySqljsDb({
    dbConfig: aggregateChainDbConfig,
  });
  chain
    .insert(aggregateChainDbConfig.schema.commandProgress)
    .values({
      singleton: 1,
      aggregateName,
      admittedThroughIndex: 0,
      finalizedThroughIndex: 0,
      compactedThroughIndex: 0,
    })
    .run();
  return chain;
});

function pendingPublication(db: IDb) {
  const { aggregateVersionChainOutbox } = aggregateVersionRepoDbConfig.schema;
  return db
    .select()
    .from(aggregateVersionChainOutbox)
    .orderBy(aggregateVersionChainOutbox.aggregateIndex)
    .all();
}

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
        origin: 'direct' as const,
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
  const config = makeConfig({ system });
  const { managedRuntime } = config;
  afterAll(() => managedRuntime.dispose());
  afterEach(() => {
    vi.restoreAllMocks();
    replayGuard.mockClear();
    replayGuardV3.mockClear();
  });

  // Admit Alice and Bob while both have access, then lose and recover Alice's
  // committed reply. The directory fixture treats Alice's recorded write as Bob's removal.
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
        const key = {
          systemId: 'sys_test',
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'acc_test',
        };
        const chain = yield* provisionAggregateChain(key.aggregateName);
        const input = {
          aggregateId: key.aggregateId,
          aggregateName: key.aggregateName,
          aggregateVersion: key.aggregateVersion,
          actorName: member.name,
          actorVersion: 1,
          commandName: 'update',
          contractVersion: 1,
          payload: '{}',
        } as const;
        const claims = {
          identity: { userId: 'alice' },
          claims: {},
          expiresAt: 5,
        };
        const session = {
          ...input,
          nodeId: 'node_alice',
          sessionName: 'web',
          sessionId: 'sesn_web',
          sessionIndex: 1,
          pushIndex: 1,
          claims: {
            ...claims,
            aggregateId: key.aggregateId,
            identityBindings: {},
            projection: {},
          },
        } as const;
        const bob = {
          ...session,
          nodeId: 'node_bob',
          claims: { ...session.claims, identity: { userId: 'bob' } },
        };
        const commitWithRecovery = <A, E, R>(tx: Effect.Effect<A, E, R>) => tx;
        const checkSessionAccess = vi.fn(async () => rpcSuccess(0));
        configureAuthoredWorker(config);
        Object.assign(env, {
          AGGREGATE_VERSION_REPO: {
            getByName: () => ({ checkSessionAccess }),
          },
        });
        for (const producer of [session, bob]) {
          const {
            nodeId,
            sessionName,
            actorName,
            actorVersion,
            aggregateVersion,
            claims,
          } = producer;
          yield* registerAggregateNodeTx(chain, {
            nodeId,
            sessionName,
            actorName,
            actorVersion,
            aggregateVersion,
            claims,
            create: true,
          });
        }
        const admission = {
          db: chain,
          key,
          admission: () => Effect.void,
          commitWithRecovery,
        };
        const accepted = yield* admitFromAggregateNode({
          ...admission,
          commands: [session, bob],
        });
        expect(accepted.map(reply => reply._tag)).toEqual([
          'Admitted',
          'Admitted',
        ]);
        expect(checkSessionAccess).toHaveBeenCalledTimes(2);
        const earlier = (yield* readAggregateCommand({
          db: chain,
          key,
          aggregateIndex: 1,
        }))!;
        const later = (yield* readAggregateCommand({
          db: chain,
          key,
          aggregateIndex: 2,
        }))!;
        assert(later.origin !== 'subscription');
        const direct = chain.transaction(tx =>
          Effect.runSync(
            appendAggregateCommand(tx, { ...input, origin: 'direct', claims }),
          ),
        );
        yield* TestClock.adjust(10);
        expect(
          yield* Effect.exit(
            admitFromAggregateNode({
              ...admission,
              commands: [{ ...bob, pushIndex: 2, sessionIndex: 2 }],
            }),
          ),
        ).toMatchObject({
          cause: { reasons: [{ error: { code: 'session-access-expired' } }] },
        });
        expect(
          yield* readAggregateCommand({ db: chain, key, aggregateIndex: 4 }),
        ).toBeNull();
        expect(checkSessionAccess).toHaveBeenCalledTimes(2);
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
        const receivedCommand = first.models.receivedCommand;
        const received = receivedCommand.drizzleSchema;
        const aliceWriteId = prefixId(receivedCommand, earlier.id);
        const readNamedAggregateApi = vi.fn(
          async (
            _address: unknown,
            _query: string,
            identity: { userId: string },
          ) => ({
            _tag: 'Success' as const,
            success:
              identity.userId === 'bob' &&
              db
                .select()
                .from(received)
                .where(eq(received.id, aliceWriteId))
                .get()
                ? 'removed'
                : role,
          }),
        );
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
          commitWithRecovery,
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
          claims.identity,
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

        // 2. An interruption leaves Alice pending and the next attempt reads again.
        const interrupted = yield* Effect.exit(
          finalizeCommand({
            ...props,
            command,
            commitWithRecovery: () => Effect.interrupt,
          }),
        );
        if (interrupted._tag === 'Success') {
          expect.fail('Expected an interrupted commit');
        }
        expect(Cause.hasInterruptsOnly(interrupted.cause)).toBe(true);
        expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(0);
        const committed = yield* finalizeCommand({ ...props, command });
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
        assert(committed.origin !== 'subscription');
        expect(committed.actorAccess).toEqual({
          _tag: 'Authorized',
          access: { role: 'writer' },
        });
        expect(
          db.select().from(first.models.receivedCommand.drizzleSchema).all(),
        ).toMatchObject([{ commandId: committed.id }]);
        yield* TestClock.adjust(100);
        // The committed reply can be lost before AggregateChain stores it.
        const recovered = yield* finalizeCommand({
          ...props,
          command: pending(),
        });
        assert(recovered.origin !== 'subscription');
        expect(recovered).toEqual(committed);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(3);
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

        // 3. The direct command waits for Bob's position. Let another delivery
        // commit both commands before the first catch-up returns a failure.
        const catchingUp = Promise.withResolvers<number>();
        const finishCatchup = Promise.withResolvers<void>();
        assert(direct.origin !== 'subscription');
        const racing = yield* finalizeCommand({
          ...props,
          command: { ...direct, outcome: null },
          replayThrough: async index => {
            catchingUp.resolve(index);
            await finishCatchup.promise;
            throw new Error('Could not read predecessor history');
          },
        }).pipe(Effect.forkChild);
        expect(yield* Effect.promise(() => catchingUp.promise)).toBe(2);
        const denied = yield* finalizeCommand({ ...props, command: pending() });
        expect(denied).toMatchObject({
          actorAccess: { _tag: 'ActorAccessDenied' },
          operations: [],
          outcome: {
            _tag: 'Failure',
            failure: { code: 'actor-access-denied' },
          },
        });
        expect(readNamedAggregateApi).toHaveBeenLastCalledWith(
          expect.objectContaining({ aggregateId: key.aggregateId }),
          'role',
          bob.claims.identity,
        );
        expect(program).toHaveBeenCalledTimes(1);
        recordOriginalCommandOutcomeTx(chain, [2], [denied], key);

        expect(readNamedAggregateApi).toHaveBeenCalledTimes(4);
        expect(replayThrough.mock.calls).toEqual([[0], [0], [0], [0], [1]]);

        // 4. A guard refusal still saves the facts used to evaluate the command.
        role = 'reader';
        const refused = yield* finalizeCommand({
          ...props,
          command: pending(),
        });
        assert(refused.origin !== 'subscription');
        finishCatchup.resolve();
        expect(yield* Fiber.join(racing)).toEqual(refused);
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
        assert(denied.origin !== 'subscription');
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
          assert(
            row.origin !== 'subscription' && evaluated.origin === row.origin,
          );
          expect(evaluated.actorAccess).toEqual(row.actorAccess);
          outputs.push(evaluated);
        }
        expect(outputs[0]!.outcome).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'aggregate-guard-failed' },
          finalizedAt: committed.outcome.finalizedAt,
        });
        expect(outputs[0]!.operations).toEqual([]);
        expect(outputs[1]!.outcome).toEqual(denied.outcome);
        expect(outputs[1]!.operations).toEqual([]);
        expect(outputs[2]!.outcome).toEqual({
          ...committed.outcome,
          finalizedAt: refused.outcome.finalizedAt,
        });
        const receivedV2 = second.models.receivedCommand.drizzleSchema;
        const replayed = parallel.select().from(receivedV2).all();
        expect(replayed).toMatchObject([{ commandId: direct.id }]);
        expect(
          yield* second.models.receivedCommand.table.decodeRow(replayed[0]),
        ).toMatchObject({ createdAt: refused.outcome.finalizedAt });
        expect(authenticateSource).not.toHaveBeenCalled();
        expect(authenticateReplay).not.toHaveBeenCalled();
        expect(replayGuard.mock.calls).toEqual([
          [claims.identity, claims.claims, 'writer'],
          [claims.identity, claims.claims, 'reader'],
        ]);
        // A second delivery cannot substitute permission for a saved denial.
        const deniedRow = rows[1]!.row;
        assert(deniedRow.origin === 'session');
        expect(
          yield* Effect.exit(
            replayCommand({
              ...props,
              db: parallel,
              key: replayKey,
              command: {
                ...deniedRow,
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
        expect(
          yield* Effect.exit(finalizeCommand({ ...props, command })),
        ).toMatchObject({
          cause: {
            reasons: [
              { error: { code: 'aggregate-committed-result-missing' } },
            ],
          },
        });
        const livePublication = pendingPublication(parallel);
        const rebuilt = yield* provisionRelease;
        const publishThrough = vi.fn((_index: number) => Effect.void);
        const prepareReplayPayload = vi.fn(async () => {
          throw new Error('Both Aggregate releases are available locally');
        });
        const getAggregateCommand = vi.fn(
          async ({ aggregateIndex }: { aggregateIndex: number }) =>
            rpcSuccess(rows[aggregateIndex - 1]?.row ?? null),
        );
        Object.assign(env, {
          AGGREGATE_CHAIN: {
            getByName: () => ({
              prepareAggregatePredecessor: async () =>
                rpcSuccess({ aggregateVersion: 1, aggregateIndex: 3 }),
              catchupAggregatePredecessor: async () => rpcSuccess(undefined),
              readPredecessorHistoryPage: async ({
                afterIndex,
                maxIndex,
              }: {
                afterIndex: number;
                maxIndex: number;
              }) => {
                const page = readLocalAggregateHistoryPage(
                  aggregateVersionArchiveDbConfig,
                  archive,
                  { afterIndex, maxIndex },
                  3,
                );
                return rpcSuccess({
                  rows: page.rows.map(({ row }) => row),
                  lastIndex: page.lastIndex,
                });
              },
              getAggregateCommand,
            }),
          },
        });
        yield* TestClock.adjust(100);
        yield* initializeAggregatePredecessor({
          ...props,
          db: rebuilt,
          key: replayKey,
          storage: { sync: async () => {} },
          aggregateRelease: second,
          prepareReplayPayload,
          publishThrough,
        });
        expect(publishThrough).toHaveBeenCalledExactlyOnceWith(3);
        expect(rebuilt.select().from(receivedV2).all()).toEqual(replayed);
        expect(pendingPublication(rebuilt)).toEqual(livePublication);
        expect(readAggregateMaterializationHead(rebuilt)).toEqual(
          readAggregateMaterializationHead(parallel),
        );
        expect(replayGuard.mock.calls.slice(2)).toEqual([
          [claims.identity, claims.claims, 'writer'],
          [claims.identity, claims.claims, 'reader'],
        ]);
        const replayArchive = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: aggregateVersionArchiveDbConfig,
        });
        yield* appendEvaluatedCommandsTx(replayArchive, {
          aggregateVersion: replayKey.aggregateVersion,
          firstAggregateIndex: 1,
          commands: outputs,
        });
        const replayChainName =
          yield* aggregateVersionChainNameUtils.makeName(replayKey);
        const originalChainName =
          yield* aggregateVersionChainNameUtils.makeName(key);
        const originalRepoName =
          yield* aggregateVersionRepoNameUtils.makeName(key);
        const histories = new Map([
          [originalChainName, archive],
          [replayChainName, replayArchive],
        ]);
        Object.assign(env, {
          AGGREGATE_VERSION_CHAIN: {
            getByName: (name: string) => ({
              getEvaluatedCommand: async ({
                aggregateIndex,
              }: {
                aggregateIndex: number;
              }) => {
                const historyDb = histories.get(name);
                return rpcSuccess(
                  historyDb
                    ? readLocalAggregateHistoryCommand(
                        aggregateVersionArchiveDbConfig,
                        historyDb,
                        aggregateIndex,
                      )
                    : null,
                );
              },
            }),
          },
          AGGREGATE_VERSION_REPO: {
            getByName: (name: string) => {
              expect(name).toBe(originalRepoName);
              return {
                readEvaluatedCommand: (
                  request: Pick<
                    Parameters<typeof readEvaluatedCommand>[0],
                    'aggregateIndex' | 'command'
                  >,
                ) =>
                  readEvaluatedCommand({ ...request, db, key }).pipe(
                    Effect.provide(AggregateProjectionReposLive),
                    Effect.map(rpcSuccess),
                    Effect.runPromise,
                  ),
              };
            },
          },
        });
        // V2's archive can reconstruct its own result without evaluating V2 again.
        const restored = yield* provisionRelease;
        yield* TestClock.adjust(100);
        for (const { row } of rows) {
          yield* replayCommand({
            ...props,
            db: restored,
            key: replayKey,
            command: row,
            source: 'pull',
            prepareReplayPayload,
          });
        }
        expect(restored.select().from(receivedV2).all()).toEqual(replayed);
        expect(pendingPublication(restored)).toEqual(livePublication);
        expect(readAggregateMaterializationHead(restored)).toEqual(
          readAggregateMaterializationHead(parallel),
        );
        expect(replayGuard).toHaveBeenCalledTimes(4);

        // V3 receives V2’s refusal from the predecessor archive. The Chain
        // still supplies V1’s successful original for this position.
        const predecessorCommand = readLocalAggregateHistoryCommand(
          aggregateVersionArchiveDbConfig,
          replayArchive,
          1,
        )!;
        expect(predecessorCommand.outcome._tag).toBe('Failure');
        const thirdDb = yield* provisionRelease;
        const thirdKey = { ...key, aggregateVersion: 3 };
        getAggregateCommand.mockClear();
        yield* replayCommand({
          ...props,
          db: thirdDb,
          key: thirdKey,
          command: predecessorCommand,
          source: 'predecessor',
          prepareReplayPayload,
        });
        expect(getAggregateCommand).toHaveBeenCalledExactlyOnceWith({
          aggregateIndex: 1,
        });
        expect(replayGuardV3).toHaveBeenCalledExactlyOnceWith(
          claims.identity,
          claims.claims,
          {},
          'writer',
          committed.outcome.finalizedAt.getTime(),
        );
        expect(
          yield* readEvaluatedCommand({
            db: thirdDb,
            key: thirdKey,
            aggregateIndex: 1,
            command: rows[0]!.row,
          }),
        ).toEqual(committed);
        expect(prepareReplayPayload).not.toHaveBeenCalled();
        expect(authenticateSource).not.toHaveBeenCalled();
        expect(authenticateReplay).not.toHaveBeenCalled();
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

        // Once V2 supplies compaction evidence, it can locate the original
        // release even though its own evaluation succeeded at position three.
        chain.transaction(tx => {
          tx.insert(aggregateChainDbConfig.schema.replaySubscribers)
            .values({
              aggregateVersion: 2,
              initializationThroughIndex: 0,
              acknowledgedAggregateIndex: 3,
              pendingBranchFloor: null,
              branchFrom: null,
              rebuildFrom: null,
            })
            .run();
          compactAggregateHistory(tx, [2]);
        });
        expect(
          yield* executeCommand({
            db: chain,
            key,
            aggregateIndex: 3,
            finalizeCommandOutbox: {
              drain: () => Effect.die('Already finalized'),
            },
          }),
        ).toEqual(refused);
        expect(readNamedAggregateApi).toHaveBeenCalledTimes(5);
        expect(program).toHaveBeenCalledTimes(4);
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

describe('Aggregate replay with selected repositories', () => {
  const config = makeConfig({
    system: makeSystem({
      name: 'transfer-replay',
      aggregates: {
        account: { releases: { 1: transferAccountV1, 2: transferAccountV2 } },
      },
      services: {},
    }),
  });
  const { managedRuntime } = config;
  afterAll(() => managedRuntime.dispose());

  const address = {
    aggregateName: 'account',
    aggregateVersion: 1,
    aggregateId: 'acc_one',
  };
  const key = { systemId: 'sys_transfer', ...address };
  const replayKey = { ...key, aggregateVersion: 2 };
  const { commandOperationOutbox } = aggregateChainDbConfig.schema;

  const openRepositoryRelease = Effect.fn('openRepositoryRelease')(function* (
    sourceAdmin = 'alice',
  ) {
    const db = yield* makeProvisionedInMemorySqljsDb({
      dbConfig: makeResourceDbConfig({
        models: transferAccountV1.models,
        otherTables: aggregateVersionRepoDbConfig.tables,
      }),
    });
    const timestamps = { createdAt: new Date(0), updatedAt: new Date(0) };
    db.insert(organizationV1.drizzleSchema)
      .values(
        yield* Effect.forEach(
          [
            { id: 'org_source', admin: sourceAdmin, accepts: false },
            { id: 'org_destination', admin: 'bob', accepts: true },
          ] as const,
          row => organizationV1.table.encodeRow({ ...row, ...timestamps }),
        ),
      )
      .run();
    db.insert(repositoryV1.drizzleSchema)
      .values(
        yield* repositoryV1.table.encodeRow({
          id: 'rep_one',
          ownerId: 'org_source',
          name: 'first',
          ...timestamps,
        }),
      )
      .run();
    return db;
  });

  it.effect(
    'deletes a previously hidden repository using the adapted editor identity',
    () =>
      Effect.gen(function* () {
        configureAuthoredWorker(config);
        const chain = yield* provisionAggregateChain(key.aggregateName);
        const db = yield* openRepositoryRelease('bob');
        chain.transaction(tx =>
          Effect.runSync(
            appendAggregateCommand(tx, {
              ...address,
              origin: 'direct',
              actorName: 'editor',
              actorVersion: 1,
              commandName: 'edit',
              contractVersion: 1,
              claims: { identity: { userId: 'alice' }, claims: {} },
              payload: JSON.stringify({ action: 'delete' }),
            }),
          ),
        );
        const execution = yield* Semaphore.make(1);
        const original = yield* finalizeCommand({
          db,
          key,
          command: readAdmittedAggregateCommand(
            readDeliverableAggregateCommand(chain)!,
            key,
          ),
          execution,
          commitWithRecovery: identity,
          replayThrough: async () => rpcSuccess(undefined),
        });
        expect(original.outcome).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'operation-row-not-found' },
        });
        expect(original.operations).toEqual([]);
        expect(
          db.select().from(repositoryV1.drizzleSchema).get(),
        ).toMatchObject({ id: 'rep_one' });
        recordOriginalCommandOutcomeTx(chain, [1], [original], key);
        const { rows } = yield* readReplayPage(chain, { afterIndex: 0 }, key);
        const command = rows[0]!.row;
        Object.assign(env, {
          AGGREGATE_VERSION_CHAIN: {
            getByName: () => ({
              getEvaluatedCommand: async () => rpcSuccess(null),
            }),
          },
        });
        const parallel = yield* openRepositoryRelease('bob');
        yield* replayCommand({
          db: parallel,
          key: replayKey,
          command,
          execution,
          commitWithRecovery: identity,
          source: 'pull',
        });
        const evaluated = yield* readEvaluatedCommand({
          db: parallel,
          key: replayKey,
          command,
          aggregateIndex: 1,
        });
        expect('claims' in evaluated && evaluated.claims).toEqual({
          identity: { userId: 'alice' },
          claims: {},
        });
        assert(
          original.origin !== 'subscription' &&
            evaluated.origin === original.origin,
        );
        expect(evaluated.actorAccess).toEqual(original.actorAccess);
        expect(evaluated).toMatchObject({
          outcome: {
            _tag: 'Success',
            finalizedAt: original.outcome.finalizedAt,
          },
          operations: [
            {
              operationName: 'delete',
              operationIndex: 1,
              resourceId: 'rep_one',
            },
          ],
        });
        expect(
          parallel.select().from(repositoryV1.drizzleSchema).all(),
        ).toEqual([]);
        expect(chain.select().from(commandOperationOutbox).all()).toEqual([]);
      }).pipe(
        Effect.provide([
          Layer.effectContext(managedRuntime.contextEffect),
          AggregateProjectionReposLive,
        ]),
      ),
  );

  it.effect.each([
    {
      commandName: 'transfer',
      payload: { destination: 'org_destination', name: 'edited', fail: false },
      originalOperations: ['update', 'command', 'move'],
      replayOperations: [
        ['update', 0],
        ['move', 2],
      ],
      outgoingCommands: 1,
      name: 'edited',
    },
    {
      commandName: 'transferOwnership',
      payload: { destination: 'org_destination' },
      originalOperations: ['move'],
      replayOperations: [['move', 0]],
      outgoingCommands: 0,
      name: 'first',
    },
  ] as const)(
    'replays and reconstructs $commandName with one ownership move',
    ({
      commandName,
      payload,
      originalOperations,
      replayOperations,
      outgoingCommands,
      name,
    }) =>
      Effect.gen(function* () {
        configureAuthoredWorker(config);
        const chain = yield* provisionAggregateChain(key.aggregateName);
        chain.transaction(tx =>
          Effect.runSync(
            appendAggregateCommand(tx, {
              ...address,
              origin: 'direct',
              actorName: 'member',
              actorVersion: 1,
              commandName,
              contractVersion: 1,
              claims: { identity: { userId: 'alice' }, claims: {} },
              payload: JSON.stringify(payload),
            }),
          ),
        );
        const execution = yield* Semaphore.make(1);
        yield* TestClock.adjust(10);
        const original = yield* finalizeCommand({
          db: yield* openRepositoryRelease(),
          key,
          command: readAdmittedAggregateCommand(
            readDeliverableAggregateCommand(chain)!,
            key,
          ),
          execution,
          commitWithRecovery: identity,
          replayThrough: async () => rpcSuccess(undefined),
        });
        assert(original.origin !== 'subscription');
        expect(original.actorAccess).toEqual({
          _tag: 'Authorized',
          access: {},
        });
        expect(original.outcome).toMatchObject({
          _tag: 'Success',
          finalizedAt: new Date(10),
        });
        expect(
          original.operations.map(operation => operation.operationName),
        ).toEqual(originalOperations);
        recordOriginalCommandOutcomeTx(chain, [1], [original], key);
        const dispatched = chain.select().from(commandOperationOutbox).all();
        expect(dispatched).toHaveLength(outgoingCommands);
        const { rows } = yield* readReplayPage(chain, { afterIndex: 0 }, key);
        const command = rows[0]!.row;
        const archive = yield* makeProvisionedInMemorySqljsDb({
          dbConfig: aggregateVersionArchiveDbConfig,
        });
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

        const parallel = yield* openRepositoryRelease();
        const input = {
          key: replayKey,
          command,
          execution,
          commitWithRecovery: identity,
        };
        yield* TestClock.adjust(100);
        yield* replayCommand({ ...input, db: parallel, source: 'pull' });
        const evaluated = yield* readEvaluatedCommand({
          ...input,
          db: parallel,
          aggregateIndex: 1,
        });
        expect(evaluated.outcome).toEqual(original.outcome);
        assert(evaluated.origin === original.origin);
        expect(evaluated.actorAccess).toEqual(original.actorAccess);
        expect(
          evaluated.operations.map(({ operationName, operationIndex }) => [
            operationName,
            operationIndex,
          ]),
        ).toEqual(replayOperations);
        const row = parallel.select().from(repositoryV1.drizzleSchema).get();
        expect(yield* repositoryV1.table.decodeRow(row)).toMatchObject({
          id: 'rep_one',
          name,
          ownerId: 'org_destination',
          updatedAt: original.outcome.finalizedAt,
        });

        yield* appendEvaluatedCommandsTx(archive, {
          aggregateVersion: 2,
          firstAggregateIndex: 1,
          commands: [evaluated],
        });
        const restored = yield* openRepositoryRelease();
        yield* TestClock.adjust(100);
        yield* replayCommand({ ...input, db: restored, source: 'pull' });
        expect(
          restored.select().from(repositoryV1.drizzleSchema).get(),
        ).toEqual(row);
        expect(readAggregateMaterializationHead(restored)).toEqual(
          readAggregateMaterializationHead(parallel),
        );
        expect(pendingPublication(restored)).toEqual(
          pendingPublication(parallel),
        );
        expect(chain.select().from(commandOperationOutbox).all()).toEqual(
          dispatched,
        );
      }).pipe(
        Effect.provide([
          Layer.effectContext(managedRuntime.contextEffect),
          AggregateProjectionReposLive,
        ]),
      ),
  );
});
