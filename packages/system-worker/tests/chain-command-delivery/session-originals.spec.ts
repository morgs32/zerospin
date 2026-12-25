import { expect, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import type { IAggregateActorSessionAccess } from '@zerospin/core/aggregateActor/types';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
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

const check = vi.fn<IAggregateActorSessionAccess['check']>(() => Effect.void);
const program = vi.fn(() => Effect.void);
const update = makeContract({
  definition: defineAggregateContract('update'),
  version: 1,
  payload: {},
  program,
});
const member = makeActor({
  definition: defineAggregateActor({ name: 'member' }),
  version: 1,
  db: viewerV1.db,
  authentication: viewerV1.authentication,
  selections: {},
  session: { exposedModels: {} },
  contracts: { update },
  sessionAccess: { check },
});
const actors = { member };
const first = makeAggregate({
  definition: accountAggregate,
  version: 1,
  actors,
});
const second = upgradeAggregate({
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
              origin: 'session',
              aggregateId: key.aggregateId,
              aggregateName: key.aggregateName,
              aggregateVersion: key.aggregateVersion,
              actorName: binding.actorName,
              actorVersion: 1,
              nodeId: binding.nodeId,
              claims: {
                aggregateId: key.aggregateId,
                identity: { userId: binding.userId },
                claims: {},
                identityBindings: {},
                projection: {},
              },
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
      Object.assign(env, {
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
        Effect.fail(makeZerospinError('session-access-revoked')),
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
      expect(program).not.toHaveBeenCalled();
      expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(0);
      expect(pending()).toEqual(command);
      const history = readReplayPage(chain, { afterIndex: 0 }, key);
      expect(yield* history).toEqual({ rows: [], lastIndex: 0 });

      // 2. Lose the committed reply before AggregateChain stores the outcome.
      const committed = yield* attempt;
      expect(committed.outcome.result._tag).toBe('Success');
      check.mockReturnValue(Effect.fail(new SessionAccessDenied()));
      const restart = {
        ...props,
        checkSessionAccess: makeSessionAccessCheck({
          db,
          aggregateRelease: first,
          aggregateId: key.aggregateId,
        }),
      };
      const recovered = yield* finalizeCommand({
        ...restart,
        command: pending(),
      });
      expect(recovered).toEqual(committed);
      expect(check).toHaveBeenCalledTimes(2);
      expect(program).toHaveBeenCalledTimes(1);
      recordOriginalCommandOutcomeTx(chain, [1], [recovered], key);

      // 3. Interrupt after authorization but before the next transaction commits.
      const interrupted = yield* Effect.exit(
        finalizeCommand({
          ...props,
          command: pending(),
          commitWithRecovery: () => Effect.interrupt,
        }),
      );
      expect(interrupted._tag).toBe('Failure');
      expect(readAggregateMaterializationHead(db).aggregateIndex).toBe(1);
      const denied = yield* finalizeCommand({ ...restart, command: pending() });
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
      expect(check).toHaveBeenCalledTimes(3);
      expect(replayThrough.mock.calls).toEqual([[0], [0], [1], [1]]);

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
      expect(check).toHaveBeenCalledTimes(3);
    }).pipe(
      Effect.provide([
        Layer.effectContext(managedRuntime.contextEffect),
        AggregateProjectionReposLive,
      ]),
    ),
);
