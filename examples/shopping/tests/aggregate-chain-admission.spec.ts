import { describe, expect, it } from '@effect/vitest';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import {
  aggregateChainDbConfig,
  compactAggregateHistory,
} from '@zerospin/system-worker/nativeAggregateSystem';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { vi } from 'vitest';

import { admitFromAggregateNodeTx } from '../../../packages/system-worker/src/AggregateChain/admitFromAggregateNode/admitFromAggregateNodeTx.ts';
import { system } from '../../../packages/system-worker/tests/chain-command-delivery/system.ts';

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

describe('AggregateChain Node admission', () => {
  const receive = {
    commandName: 'receiveCommand',
    contractVersion: 1,
    payload: '{}',
    aggregateId: accountViewerNode.claims.aggregateId,
    aggregateName: 'account',
    aggregateVersion: 1,
  };
  const push = {
    ...receive,
    ...accountViewerNode,
    sessionId: 'sesn_writer',
    sessionIndex: 1,
    pushIndex: 1,
  } as const;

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
