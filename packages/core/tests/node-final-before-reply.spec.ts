import { describe, expect, it } from '@effect/vitest';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { assignedA } from './fixtures/recovery/counter.ts';
import {
  first,
  openAggregateOrigin,
  openServiceOrigin,
  second,
  sessionId,
  withIds,
} from './fixtures/recovery/counterPair.ts';
import { fixtureView } from './fixtures/recovery/seedPagedAggregateNode.ts';

const commandName = 'incrementPair';
const finalHash = '1'.repeat(64);
const admission = { _tag: 'Admitted', id: assignedA } as const;
const resolution = { id: assignedA, commandName, failure: null };
const final = {
  ...resolution,
  dispositionChainHash: finalHash,
  delta: { upserted: [], deleted: [] },
};
const unallocated = {
  sessionIndex: 1,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
};
const once = [
  { id: first.id, amount: 1 },
  { id: second.id, amount: 9 },
];

describe('Final resolution before the retention reply reaches a replica', () => {
  // 1. Resolve A before its reply. 2. Stage B. 3. Install the snapshot and retry A.
  it.effect(
    'Aggregate settles the original once and replays the later edit',
    () =>
      Effect.gen(function* () {
        const {
          node,
          replica,
          attachment,
          initial,
          incrementPair,
          readReplica,
          readNode,
        } = yield* openAggregateOrigin;
        let command!: IAggregateNodeCommand;
        const a = yield* stageAggregateSessionCommandTx(replica.db, {
          ...incrementPair,
          payload: {},
          onCommandStaged: input => {
            command = input;
          },
        });
        expect(a.stagingOutcome.result).toBe(1);
        const staged = readReplica();
        expect(staged.commands).toMatchObject([
          { ...unallocated, aggregateIndex: null },
        ]);
        expect(staged.resources).toMatchObject(once);

        // 1 — The Session has seen neither the allocation nor the final.
        const retained = yield* Effect.promise(() => node.accept(command));
        const { nodeId, nodeIndex, pushIndex } = retained;
        const original = (yield* Effect.promise(readNode)).commands[0]!;
        expect(original.id).toBeNull();
        const through = { aggregateIndex: 1, dispositionChainHash: finalHash };
        const {
          claims,
          nodeIndex: _nodeIndex,
          stagingOutcome: _stagingOutcome,
          ...stored
        } = command;
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: '0'.repeat(64) },
              through,
              delta: final.delta,
            },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [
              {
                ...stored,
                ...through,
                nodeId,
                pushIndex,
                id: assignedA,
                identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                  claims.identity,
                ),
                outcome: {
                  _tag: 'Success',
                  success: 1,
                  finalizedAt: new Date(42),
                },
              },
            ],
          }),
        );
        const captured = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [command] }),
        );
        expect(captured).toMatchObject({
          nodeIndex: nodeIndex + 1,
          pushIndex: 1,
          outcomeIndex: 1,
          metadata: { aggregateIndex: 1, admittedThroughPushIndex: 1 },
          resources: [first, second],
        });
        expect(captured.commandCoverage).toEqual([
          {
            ...retained,
            commandName,
            resolution: { ...resolution, aggregateIndex: 1 },
          },
        ]);
        expect(readReplica()).toEqual(staged);

        // 2 — B sees A locally but wasn't in the captured snapshot.
        const b = yield* stageAggregateSessionCommandTx(replica.db, {
          ...incrementPair,
          payload: {},
        });
        expect(b.stagingOutcome.result).toBe(2);
        const before = readReplica();
        expect(before.resources[0]).toMatchObject({ amount: 2 });
        // 3 — Installation retires only A. Both retries are inert.
        yield* installAggregateNodeView({
          ...replica,
          delivery: { ...captured, _tag: 'Snapshot', generation: 0 },
        });
        const settled = readReplica();
        expect(settled.commands).toEqual([
          {
            ...staged.commands[0],
            nodeId,
            nodeIndex,
            pushIndex,
            aggregateIndex: 1,
            inverseOperations: null,
          },
          { ...before.commands[1], inverseOperations: expect.any(String) },
        ]);
        expect(settled.resources).toMatchObject(once);
        expect(settled.metadata).toEqual([
          {
            sessionId,
            lastSessionIndex: 2,
            afterNodeIndex: initial.nodeIndex + 2,
            aggregateIndex: 1,
            dispositionChainHash: finalHash,
          },
        ]);

        yield* Effect.promise(async () => {
          const durable = await readNode();
          expect(durable.commands).toEqual([
            {
              ...original,
              id: assignedA,
              aggregateIndex: 1,
              dispositionChainHash: finalHash,
              disposition: 'Success',
              result: '1',
              finalizedAt: 42,
            },
          ]);
          await node.admitted({ pushIndex, admission });
          expect(await readNode()).toEqual(durable);
          expect(await node.accept(command)).toEqual(retained);
          expect(await readNode()).toEqual(durable);
          expect(readReplica()).toEqual(settled);
        });
      }).pipe(withIds),
  );

  // 1. Resolve A before its reply. 2. Stage B. 3. Install the snapshot and retry A.
  it.effect(
    'Service settles the original once and replays the later edit',
    () =>
      Effect.gen(function* () {
        const { node, replica, incrementPair, readReplica, readNode } =
          yield* openServiceOrigin;
        const { command, result } = yield* stageServiceSessionCommandTx({
          ...incrementPair,
          payload: {},
        });
        expect(result).toBe(1);
        const staged = readReplica();
        expect(staged.commands).toMatchObject([
          { ...unallocated, serviceIndex: null },
        ]);
        expect(staged.resources).toMatchObject(once);

        // 1 — The Session has seen neither the allocation nor the final.
        const retained = yield* Effect.promise(() => node.accept(command));
        const { nodeId, nodeIndex, pushIndex } = retained;
        const original = (yield* Effect.promise(readNode)).commands[0]!;
        expect(original.id).toBeNull();
        yield* Effect.promise(() =>
          node.receiveCommand({
            ...final,
            pushIndex,
            serviceIndex: 1,
            outcome: { _tag: 'Success', success: 1, finalizedAt: new Date(42) },
          }),
        );
        const captured = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [command] }),
        );
        expect(captured).toMatchObject({
          nodeIndex: 2,
          pushIndex: 1,
          outcomeIndex: 1,
          metadata: { serviceIndex: 1, admittedThroughPushIndex: 1 },
          resources: [first, second],
        });
        expect(captured.commandCoverage).toEqual([
          {
            ...retained,
            commandName,
            resolution: { ...resolution, serviceIndex: 1 },
          },
        ]);
        expect(readReplica()).toEqual(staged);

        // 2 — B sees A locally but wasn't in the captured snapshot.
        const b = yield* stageServiceSessionCommandTx({
          ...incrementPair,
          payload: {},
        });
        expect(b.result).toBe(2);
        const before = readReplica();
        expect(before.resources[0]).toMatchObject({ amount: 2 });
        // 3 — Installation retires only A. Both retries are inert.
        yield* installServiceNodeView({
          ...replica,
          delivery: { ...captured, _tag: 'Snapshot', generation: 0 },
        });
        const settled = readReplica();
        expect(settled.commands).toEqual([
          {
            ...staged.commands[0],
            nodeId,
            nodeIndex,
            pushIndex,
            serviceIndex: 1,
            inverseOperations: null,
          },
          { ...before.commands[1], inverseOperations: expect.any(String) },
        ]);
        expect(settled.resources).toMatchObject(once);
        expect(settled.metadata).toEqual([
          {
            lastSessionIndex: 2,
            afterNodeIndex: 2,
            serviceIndex: 1,
            dispositionChainHash: finalHash,
          },
        ]);

        yield* Effect.promise(async () => {
          const durable = await readNode();
          expect(durable.commands).toHaveLength(2);
          expect(durable.commands[0]).toEqual({
            ...original,
            id: assignedA,
            executedServiceIndex: 1,
            executedDispositionChainHash: finalHash,
            disposition: 'Success',
            result: '1',
            finalizedAt: 42,
          });
          await node.admitted({ pushIndex, admission });
          expect(await readNode()).toEqual(durable);
          expect(await node.accept(command)).toEqual(retained);
          expect(await readNode()).toEqual(durable);
          expect(readReplica()).toEqual(settled);
        });
      }).pipe(withIds),
  );
});
