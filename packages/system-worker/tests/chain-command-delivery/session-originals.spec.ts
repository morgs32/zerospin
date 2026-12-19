import { expect, it } from '@effect/vitest';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import type { IAggregateActorSessionAccess } from '@zerospin/core/aggregateActor/types';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { finalizeCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommand';
import { makeSessionAccessCheck } from '@zerospin/owner-release-worker/AggregateVersionRepo/makeSessionAccessCheck';
import { replayCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/replayCommands/replayCommand';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import { afterAll, vi } from 'vitest';

import type { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import { readAdmittedAggregateCommand } from '../../src/AggregateChain/readAdmittedAggregateCommand.ts';
import { readDeliverableAggregateCommand } from '../../src/AggregateChain/readDeliverableAggregateCommand.ts';
import { readReplayPage } from '../../src/AggregateChain/readReplayPage.ts';
import { recordOriginalCommandOutcomeTx } from '../../src/AggregateChain/recordOriginalCommandOutcomeTx.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { readAggregateMaterializationHead } from '../../src/AggregateVersionRepo/readAggregateMaterializationHead.ts';
import { AggregateProjectionReposLive } from '../../src/repoServices/AggregateProjectionReposLive.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const accessSince = new Date(100);
const check = vi.fn<IAggregateActorSessionAccess['check']>(() =>
  Effect.succeed(accessSince),
);
const program = vi.fn(() => Effect.void);
const update = makeAggregateContractRelease(defineAggregateContract('update'), {
  version: 1,
  payload: {},
  program,
});
const member = makeAggregateActorRelease(
  { name: 'member' },
  {
    version: 1,
    db: viewerV1.db,
    authentication: viewerV1.authentication,
    selections: {},
    exposedModels: {},
    contracts: { update },
    sessionAccess: { check },
  },
);
const actors = { member };
const first = makeAggregateRelease(accountAggregate, { version: 1, actors });
const second = makeAggregateRelease(accountAggregate, {
  version: 2,
  actors,
  rebuildFrom: first,
});
const system = makeSystem({
  name: 'session-originals',
  aggregates: { account: { releases: { 1: first, 2: second } } },
  services: {},
});

const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

function rpcSuccess<A>(success: A) {
  return {
    result: { _tag: 'Success' as const, success },
    telemetry: emptyTelemetryBatch(),
  };
}

// 1. Block on an outage. 2. Recover a lost reply. 3. Deny the next original.
// 4. Replay both outcomes on another release.
it.effect(
  'retries originals in order and skips access checks during committed recovery and replay',
  () =>
    Effect.gen(function* () {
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
      const [earlier, later] = chain.transaction(tx =>
        [1, 2].map(pushIndex =>
          Effect.runSync(
            appendAggregateCommand(tx, {
              kind: 'actor',
              aggregateId: key.aggregateId,
              aggregateName: key.aggregateName,
              aggregateVersion: key.aggregateVersion,
              actorName: binding.actorName,
              actorVersion: 1,
              nodeId: binding.nodeId,
              claims: { aggregateId: key.aggregateId, userId: binding.userId },
              sessionName: 'web',
              commandName: 'update',
              contractVersion: 1,
              payload: '{}',
              pushIndex,
            }),
          ),
        ),
      );
      const provisionRelease = makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateVersionRepoDbConfig,
      });
      const db = yield* provisionRelease;
      const replayThrough = vi.fn(async (_index: number) =>
        rpcSuccess(undefined),
      );
      const applyOriginalSessionAccess = vi
        .fn<AggregateChain['applyOriginalSessionAccess']>()
        .mockResolvedValueOnce(rpcSuccess(true))
        .mockResolvedValue(rpcSuccess(false));
      Object.assign(env, {
        AGGREGATE_CHAIN: { getByName: () => ({ applyOriginalSessionAccess }) },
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
        checkSessionAccess: makeSessionAccessCheck({
          db,
          aggregateRelease: first,
          aggregateId: key.aggregateId,
        }),
        execution: yield* Semaphore.make(1),
        commitWithRecovery: <A, E, R>(tx: Effect.Effect<A, E, R>) => tx,
      };
      const pending = () =>
        readAdmittedAggregateCommand(
          readDeliverableAggregateCommand(chain)!,
          key,
        );
      // 1. A failed check leaves the first original pending.
      check.mockReturnValueOnce(
        Effect.fail(makeZerospinError('session-grant-unavailable')),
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
      expect(replayThrough).toHaveBeenCalledBefore(check);
      expect(check).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          aggregateId: key.aggregateId,
          userId: binding.userId,
        }),
      );
      expect(applyOriginalSessionAccess).not.toHaveBeenCalled();
      expect(program).not.toHaveBeenCalled();
      expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(0);
      expect(pending()).toEqual(command);
      const history = readReplayPage(chain, { afterIndex: 0 }, key);
      expect(yield* history).toEqual({ rows: [], lastIndex: 0 });

      // 2. Lose the committed reply before AggregateChain stores the outcome.
      const committed = yield* attempt;
      expect(committed.outcome.result._tag).toBe('Success');
      expect(applyOriginalSessionAccess).toHaveBeenCalledWith({
        ...binding,
        accessSince,
      });
      expect(applyOriginalSessionAccess).toHaveBeenCalledBefore(program);
      const recovered = yield* finalizeCommand({
        ...props,
        command: pending(),
      });
      expect(recovered).toEqual(committed);
      expect(check).toHaveBeenCalledTimes(2);
      expect(program).toHaveBeenCalledTimes(1);
      recordOriginalCommandOutcomeTx(chain, [1], [recovered], key);

      // 3. AggregateChain rechecks the Node's grant despite the local cache.
      const denied = yield* finalizeCommand({ ...props, command: pending() });
      expect(denied).toMatchObject({
        operations: [],
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'session-access-revoked' },
          },
        },
      });
      expect(program).toHaveBeenCalledTimes(1);
      recordOriginalCommandOutcomeTx(chain, [2], [denied], key);
      expect(readDeliverableAggregateCommand(chain)).toBeUndefined();
      expect(check).toHaveBeenCalledTimes(2);
      expect(replayThrough.mock.calls).toEqual([[0], [0], [1]]);

      // 4. Replay respects the recorded denial without a fresh check.
      const { rows } = yield* history;
      expect(rows.map(({ row }) => row)).toEqual([
        { ...earlier, outcome: committed.outcome },
        { ...later, outcome: denied.outcome },
      ]);
      const parallel = yield* provisionRelease;
      for (const { row } of rows) {
        yield* replayCommand({
          ...props,
          db: parallel,
          key: { ...key, aggregateVersion: 2 },
          command: row,
          source: 'pull',
        });
        expect(program).toHaveBeenCalledTimes(2);
      }
      expect(readAggregateMaterializationHead(parallel).aggregateIndex).toBe(2);
      expect(check).toHaveBeenCalledTimes(2);
      expect(applyOriginalSessionAccess).toHaveBeenCalledTimes(2);
    }).pipe(
      Effect.provide([
        Layer.effectContext(managedRuntime.contextEffect),
        AggregateProjectionReposLive,
      ]),
    ),
);
