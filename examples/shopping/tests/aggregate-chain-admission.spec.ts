import { describe, expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  aggregateChainDbConfig,
  compactAggregateHistory,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { configureAuthoredWorker } from '@zerospin/system-worker/workerConfiguration/workerConfiguration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { identity } from 'effect/Function';
import { vi } from 'vitest';

import { transitionAgentNodeProducerTx } from '../../../packages/system-worker/src/agentNodeProducer/transitionAgentNodeProducerTx.ts';
import {
  admitAggregateAgentCommandTx,
  matchesAggregateAgentProducer,
} from '../../../packages/system-worker/src/AggregateChain/admitAggregateAgentCommandTx.ts';
import { admitFromAggregateNode } from '../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNode.ts';
import { admitFromAggregateNodeTx } from '../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts';
import { validateAggregateSubmission } from '../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/validateAggregateSubmission.ts';
import { admitRecordedAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/admitRecordedAggregateCommand.ts';
import { serviceCommandProducer } from '../../../packages/system-worker/src/commandOperations/recordedCommandProducer.ts';
import { resolveAdmissionGrant } from '../../../packages/system-worker/src/ownerOperations/admissionGrant.ts';
import config, {
  system,
} from '../../../packages/system-worker/tests/chain-command-delivery/system.ts';

import { accountViewerNode, readAdmission } from './aggregateAdmission.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const registered = makeSystemSpec({ system });
const key = {
  systemId: 'sys_delivery',
  aggregateName: 'account',
  aggregateId: accountViewerNode.claims.aggregateId,
};
const { schema } = aggregateChainDbConfig;
const provisionChain = Effect.gen(function* () {
  const db = yield* makeProvisionedInMemorySqljsDb({
    dbConfig: aggregateChainDbConfig,
  });
  db.insert(schema.commandProgress)
    .values({
      singleton: 1,
      aggregateName: key.aggregateName,
      admittedThroughIndex: 0,
      finalizedThroughIndex: 0,
      compactedThroughIndex: 0,
    })
    .run();
  // A live Chain can acknowledge a branch independently of Node admission.
  // This isolated transaction owns every change to replay enrollment.
  const readState = () => ({
    ...readAdmission({ db, schema }),
    subscribers: db.select().from(schema.replaySubscribers).all(),
  });
  return { db, readState };
});

const localHistory = Effect.provideService(AggregateVersionChains, {
  getRepo: () =>
    Effect.die('All admitted commands should still be retained locally'),
});

const receive = {
  commandName: 'receiveCommand',
  contractVersion: 1,
  payload: '{}',
  aggregateId: accountViewerNode.claims.aggregateId,
  aggregateName: 'account',
  aggregateVersion: 1,
};

describe('AggregateChain Node admission', () => {
  const push = {
    ...receive,
    ...accountViewerNode,
    sessionId: 'sesn_writer',
    sessionIndex: 1,
    pushIndex: 1,
  } as const;

  const observation = {
    _tag: 'Success',
    success: null,
    recordedAt: '1970-01-01T00:00:01.000Z',
  };

  it.effect.each([
    { field: 'missing position', changed: { pushIndex: undefined } },
    { field: 'zero position', changed: { pushIndex: 0 } },
    { field: 'unsafe position', changed: { pushIndex: 2 ** 53 } },
    { field: 'null Node', changed: { nodeId: null } },
    { field: 'null Session', changed: { sessionName: null } },
    { field: 'missing Session ID', changed: { sessionId: undefined } },
    { field: 'zero Session index', changed: { sessionIndex: 0 } },
    { field: 'Agent fields', changed: { agentName: 'background' } },
    { field: 'forged origin', changed: { origin: 'direct' } },
    {
      field: 'continuation origin',
      changed: {
        origin: 'continuation',
        sourceIndex: 1,
        operationIndex: 0,
      },
    },
    { field: 'external outcome', changed: { externalOutcome: observation } },
    { field: 'aggregateName', changed: { aggregateName: 'other' } },
  ])('refuses a fresh Node push with invalid $field', ({ changed }) =>
    Effect.gen(function* () {
      expect(yield* validateAggregateSubmission([push], key)).toEqual([push]);
      const failed = yield* Effect.exit(
        validateAggregateSubmission([{ ...push, ...changed }], key),
      );
      expect(Exit.findError(failed)).toMatchObject({
        success: { code: 'aggregate-chain-command-invalid' },
      });
    }),
  );

  it.effect.each([
    {
      field: 'unknown Actor',
      code: 'command-admission-grant-invalid',
      changed: { actorName: 'reader' },
    },
    {
      field: 'unknown Actor version',
      code: 'command-admission-grant-invalid',
      changed: { actorVersion: 2 },
    },
    {
      field: 'unknown contract',
      code: 'command-admission-grant-invalid',
      changed: { commandName: 'unregistered' },
    },
    {
      field: 'contract version',
      code: 'command-admission-grant-invalid',
      changed: { contractVersion: 2 },
    },
    {
      field: 'gap',
      changed: { pushIndex: 2 },
      code: 'node-admission-index-mismatch',
    },
  ])('refuses a fresh Node push with invalid $field', ({ changed, code }) =>
    Effect.gen(function* () {
      const { db, readState } = yield* provisionChain;
      const before = readState();
      configureAuthoredWorker(config);
      const admission = vi.fn((_version: number) => Effect.void);
      const commit = vi.fn();
      const { contract } = yield* resolveAdmissionGrant({
        systemSpec: registered,
        command: { ...push, origin: 'session' },
      });
      expect(contract).toMatchObject({
        commandName: push.commandName,
        version: push.contractVersion,
      });

      const failed = yield* Effect.exit(
        admitFromAggregateNode({
          db,
          key,
          admission,
          commands: [{ ...push, ...changed }],
          commitWithRecovery: transaction => {
            commit();
            return transaction;
          },
        }),
      );
      expect(Exit.findError(failed)).toMatchObject({ success: { code } });
      if ('pushIndex' in changed) {
        expect(admission).not.toHaveBeenCalled();
      } else {
        expect(admission).toHaveBeenCalledExactlyOnceWith(1);
      }
      expect(commit).not.toHaveBeenCalled();
      expect(readState()).toEqual(before);
    }).pipe(localHistory),
  );

  it.effect.each([
    {
      field: 'payload',
      changed: { payload: '{"changed":true}' },
      code: 'node-admission-conflict',
    },
    {
      field: 'contract name',
      changed: { commandName: 'other' },
      code: 'node-admission-conflict',
    },
    {
      field: 'contract version',
      changed: { contractVersion: 2 },
      code: 'node-admission-conflict',
    },
    {
      field: 'Session ID',
      changed: { sessionId: 'sesn_changed' },
      code: 'node-admission-conflict',
    },
    {
      field: 'Session index',
      changed: { sessionIndex: 2 },
      code: 'node-admission-conflict',
    },
    {
      field: 'gap',
      changed: { pushIndex: 3 },
      code: 'node-admission-index-mismatch',
    },
    {
      field: 'Actor version',
      changed: { pushIndex: 2, actorVersion: 2 },
      code: 'node-admission-identity-mismatch',
    },
    {
      field: 'claims',
      changed: {
        pushIndex: 2,
        claims: { ...accountViewerNode.claims, identity: { userId: 'two' } },
      },
      code: 'node-admission-identity-mismatch',
    },
    {
      field: 'aggregate name',
      changed: { aggregateName: 'other' },
      code: 'aggregate-command-scope-mismatch',
    },
    {
      field: 'aggregate ID',
      changed: { aggregateId: 'acc_other' },
      code: 'aggregate-command-scope-mismatch',
    },
    {
      field: 'missing contract',
      changed: { pushIndex: 2, commandName: 'unknown' },
      code: 'command-admission-grant-invalid',
    },
    {
      field: 'wrong grant',
      changed: { pushIndex: 2, contractVersion: 2 },
      code: 'command-admission-grant-invalid',
    },
  ] as const)(
    'rolls back the first push when the second fails ($field)',
    ({ changed, code }) =>
      Effect.gen(function* () {
        const { db, readState } = yield* provisionChain;
        const before = readState();
        const failed = yield* Effect.exit(
          admitFromAggregateNodeTx(db, {
            key,
            entries: [
              { command: push, registered },
              { command: { ...push, ...changed }, registered },
            ],
          }),
        );
        expect(Exit.findError(failed)).toMatchObject({ success: { code } });
        expect(readState()).toEqual(before);
      }),
  );

  it.effect.each([
    { lastCommandId: null },
    { lastCommandId: 'cmd_account_wrong' },
  ])(
    'rejects a retained push with checkpoint id $lastCommandId',
    ({ lastCommandId }) =>
      Effect.gen(function* () {
        const { db, readState } = yield* provisionChain;
        const admission = admitFromAggregateNodeTx(db, {
          key,
          entries: [{ command: push, registered }],
        });
        expect(yield* admission).toMatchObject([{ _tag: 'Admitted' }]);
        db.update(schema.nodeProducers).set({ lastCommandId }).run();
        const before = readState();
        expect(before.nodes).toMatchObject([{ lastCommandId }]);
        const failed = yield* Effect.exit(admission);
        expect(Exit.findError(failed)).toMatchObject({
          success: { code: 'node-admission-checkpoint-invalid' },
        });
        expect(readState()).toEqual(before);
      }),
  );

  // 1. Admit two producers. 2. Retry their page. 3. Compact the published prefix.
  it.effect('keeps independent producer checkpoints after compaction', () =>
    Effect.gen(function* () {
      const { db, readState } = yield* provisionChain;
      expect(readState().progress).toMatchObject({
        admittedThroughIndex: 0,
        finalizedThroughIndex: 0,
      });
      // 1. One producer contributes two pushes. A second contributes one.
      const entries = [
        push,
        { ...push, sessionIndex: 2, pushIndex: 2 },
        { ...push, nodeId: 'node_other', sessionId: 'sesn_other' as const },
      ].map(command => ({ command, registered }));
      const admission = admitFromAggregateNodeTx(db, { key, entries });
      const admitted = yield* admission;
      expect(admitted).toEqual(
        Array(3).fill({
          _tag: 'Admitted',
          id: expect.stringMatching(/^cmd_account_/),
        }),
      );
      const beforeRetry = readState();
      const { commands, nodes, progress } = beforeRetry;
      const ids = commands.map(command => command.id);
      expect(new Set(ids).size).toBe(3);
      expect(admitted).toEqual(ids.map(id => ({ _tag: 'Admitted', id })));

      // 2. Only the most recent push for each producer returns its command ID.
      expect(yield* admission).toEqual([
        { _tag: 'AlreadyAdmitted' },
        admitted[1],
        admitted[2],
      ]);
      expect(readState()).toEqual(beforeRetry);
      expect(progress).toMatchObject({
        admittedThroughIndex: 3,
        finalizedThroughIndex: 0,
      });
      expect(nodes).toHaveLength(2);
      expect(nodes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            nodeId: push.nodeId,
            lastPushIndex: 2,
            lastCommandId: ids[1],
          }),
          expect.objectContaining({
            nodeId: 'node_other',
            lastPushIndex: 1,
            lastCommandId: ids[2],
          }),
        ]),
      );

      // 3. Finalization and publication now cover all three admitted commands.
      db.transaction(tx => {
        tx.update(schema.commandProgress)
          .set({ finalizedThroughIndex: 3 })
          .run();
        tx.insert(schema.replaySubscribers)
          .values({
            aggregateVersion: 1,
            initializationThroughIndex: 0,
            acknowledgedAggregateIndex: 3,
          })
          .run();
        compactAggregateHistory(tx, [1]);
      });
      expect(readState()).toMatchObject({
        nodes,
        progress: { compactedThroughIndex: 3 },
        commands: [],
      });
    }),
  );
});

describe('AggregateChain Agent admission', () => {
  it.effect.each([
    { field: 'source.aggregateName', source: { aggregateName: 'other' } },
    { field: 'source.aggregateId', source: { aggregateId: 'acc_other' } },
    { field: 'command.aggregateName', command: { aggregateName: 'other' } },
    { field: 'command.aggregateId', command: { aggregateId: 'acc_other' } },
    { field: 'command.agentName', command: { agentName: 'other' } },
  ])('refuses a mismatched Aggregate Agent $field', ({ source, command }) =>
    Effect.gen(function* () {
      const { db, readState } = yield* provisionChain;
      const agent = { agentName: 'background', agentVersion: 1 };
      yield* transitionAgentNodeProducerTx(db, agent, 'activate');
      const before = readState();
      expect(before.agents).toEqual([{ ...agent, lastPushIndex: 0 }]);
      const producer = { ...key, agentName: agent.agentName };
      const input = { ...receive, ...agent };
      expect(matchesAggregateAgentProducer(key, producer, input)).toBe(true);

      const changed = {
        key,
        source: { ...producer, ...source },
        command: { ...input, ...command },
        pushIndex: 1,
      };
      expect(
        matchesAggregateAgentProducer(key, changed.source, changed.command),
      ).toBe(false);
      const failed = yield* Effect.exit(
        admitAggregateAgentCommandTx(db, changed, registered),
      );
      expect(Exit.findError(failed)).toMatchObject({
        success: { code: 'aggregate-producer-binding-invalid' },
      });
      expect(readState()).toEqual(before);
    }),
  );
});

describe('AggregateChain recorded admission', () => {
  const source = serviceCommandProducer.address({
    systemId: key.systemId,
    serviceName: 'dispatcher',
  });
  const delivery = {
    key,
    source,
    command: receive,
    commitWithRecovery: identity,
  };

  // 1. Fill the backlog. 2. Retry its last position. 3. Try stale and fresh positions.
  it.effect(
    'keeps the last recorded assignment reusable at Aggregate capacity',
    () =>
      Effect.gen(function* () {
        const { db, readState } = yield* provisionChain;
        // 1. Admit 64 distinct operations from one source.
        for (let index = 1; index <= 64; index += 1) {
          yield* admitRecordedAggregateCommand(
            db,
            {
              ...delivery,
              position: { sourceIndex: index * 2, operationIndex: 3 },
            },
            registered,
          );
        }
        const before = readState();
        const position = { sourceIndex: 128, operationIndex: 3 };
        expect(before.recorded).toEqual([
          { source, ...position, destinationIndex: 64 },
        ]);
        expect(before.progress?.admittedThroughIndex).toBe(64);
        expect(before.commands).toHaveLength(64);

        // 2. The current position needs neither new grant evidence nor another slot.
        const retry = yield* admitRecordedAggregateCommand(
          db,
          { ...delivery, position },
          undefined,
        );
        expect(retry).toEqual({
          acknowledgedSourceIndex: 128,
          acknowledgedOperationIndex: 3,
          destinationIndex: 64,
          id: before.commands.at(-1)?.id,
        });
        expect(readState()).toEqual(before);

        // 3. A stale position fails before capacity is checked.
        for (const [changed, code] of [
          [
            { sourceIndex: 126, operationIndex: 4 },
            'recorded-command-position-stale',
          ],
          [
            { sourceIndex: 128, operationIndex: 2 },
            'recorded-command-position-stale',
          ],
          [
            { sourceIndex: 128, operationIndex: 4 },
            'aggregate-admission-backlog-full',
          ],
        ] as const) {
          const failed = yield* Effect.exit(
            admitRecordedAggregateCommand(
              db,
              { ...delivery, position: changed },
              registered,
            ),
          );
          expect(Exit.findError(failed)).toMatchObject({ success: { code } });
          expect(readState()).toEqual(before);
        }
      }).pipe(localHistory),
  );

  // 1. Assign the source position. 2. Retry with a different retained input.
  it.effect.each([
    { field: 'commandName', changed: { commandName: 'other' } },
    { field: 'contractVersion', changed: { contractVersion: 2 } },
    { field: 'payload', changed: { payload: '{"changed":true}' } },
  ])('refuses a recorded retry with different $field', ({ changed }) =>
    Effect.gen(function* () {
      const { db, readState } = yield* provisionChain;
      // 1. The first delivery receives a durable command ID and index.
      const position = { sourceIndex: 8, operationIndex: 3 };
      const admitted = yield* admitRecordedAggregateCommand(
        db,
        { ...delivery, position },
        registered,
      );
      expect(admitted).toEqual({
        acknowledgedSourceIndex: 8,
        acknowledgedOperationIndex: 3,
        destinationIndex: 1,
        id: expect.stringMatching(/^cmd_account_/u),
      });
      const before = readState();

      // 2. Compare the retry to that assignment without fresh grant evidence.
      const failed = yield* Effect.exit(
        admitRecordedAggregateCommand(
          db,
          { ...delivery, position, command: { ...receive, ...changed } },
          undefined,
        ),
      );
      expect(Exit.findError(failed)).toMatchObject({
        success: { code: 'aggregate-recorded-command-conflict' },
      });
      expect(readState()).toEqual(before);
    }).pipe(localHistory),
  );
});
