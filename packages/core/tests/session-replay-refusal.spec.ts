import { describe, expect, it } from '@effect/vitest';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateCheckpointView } from '@zerospin/core/aggregateSession/aggregateCheckpointView';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { encodeError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { authorV1 } from './fixtures/recovery/authorV1.ts';
import { counterV1 } from './fixtures/recovery/counter.ts';
import {
  first,
  openAggregateOrigin,
  openServiceOrigin,
  second,
  sessionId,
  withIds,
} from './fixtures/recovery/counterPair.ts';
import { createDraftV1 } from './fixtures/recovery/createDraftV1.ts';
import { draftV1 } from './fixtures/recovery/draftV1.ts';
import { editDraftV1 } from './fixtures/recovery/editDraftV1.ts';
import {
  cleanupDefect,
  editWithDefectV1,
} from './fixtures/recovery/editWithDefectV1.ts';
import { mailboxV1 } from './fixtures/recovery/mailboxV1.ts';
import { openDraftReplica } from './fixtures/recovery/openDraftReplica.ts';
import { fixtureView } from './fixtures/recovery/seedPagedAggregateNode.ts';

const deletion = {
  upserted: [],
  deleted: [{ modelName: 'counter', id: second.id }],
};
const removeSecond = {
  id: 'cmd_delete_second',
  commandName: 'foreignChange',
  failure: null,
  dispositionChainHash: '1'.repeat(64),
  delta: deletion,
} as const;
const restoreSecond = {
  id: 'cmd_restore_second',
  commandName: 'foreignChange',
  failure: null,
  dispositionChainHash: '2'.repeat(64),
  delta: { upserted: [{ ...first, amount: 10 }, second], deleted: [] },
} as const;
const delta = { _tag: 'Delta', generation: 0 } as const;
const state = { localAvailability: 'available', blockedWork: false };
const absentB = {
  sessionId,
  sessionIndex: 2,
  commandName: 'incrementPair',
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  resolution: null,
};
const resumedInverses = [
  {
    resourceId: first.id,
    operationName: 'update',
    inverseOperation: '{"attributes":{"amount":11}}',
  },
  {
    resourceId: second.id,
    operationName: 'update',
    inverseOperation: '{"attributes":{"amount":9}}',
  },
];
const rolledBack = [{ id: first.id, amount: 0 }];
const replayed = [
  { id: first.id, amount: 12 },
  { id: second.id, amount: 9 },
];

describe('Expected replay refusal preserves pending originals', () => {
  /*
   * 1. Predict both commands and try to deliver Alice's original to Bob.
   * 2. Execute the create with the private folder relationship available.
   * 3. Install the refusal while the edit is still local to Alice's tab.
   */
  it.effect(
    'keeps the original offline edit when a wrong-owner draft is rejected',
    () =>
      Effect.gen(function* () {
        const {
          node,
          attachment,
          replica,
          installed,
          staging,
          staged,
          readCommands,
          readDrafts,
        } = yield* openDraftReplica('alice');
        // 1 — Only Alice can retain her original.
        const created = yield* stageAggregateSessionCommandTx(replica.db, {
          ...staging,
          contractName: 'createDraft',
          contract: createDraftV1,
          payload: { folderId: 'fld_bob' },
        });
        const edit = yield* stageAggregateSessionCommandTx(replica.db, {
          ...staging,
          contractName: 'editDraft',
          contract: editDraftV1,
          payload: {
            subject: ' Revised ',
            link: new URL('https://mail.example/'),
          },
        });
        const original = { subject: ' Revised ', editorId: 'alice' };
        expect(readDrafts()).toMatchObject([
          { folderId: 'fld_bob', subject: 'Revised' },
        ]);
        expect(JSON.parse(staged[1]!.payload)).toEqual({
          ...original,
          editedAt: new Date(0).toISOString(),
          link: JSON.stringify('https://mail.example/'),
        });
        expect(edit.payload).toMatchObject(original);
        expect(edit.payload.editedAt).toEqual(new Date(0));
        expect(edit.payload.link?.href).toBe('https://mail.example/');
        const pendingEdit = readCommands()[1]!;
        expect(pendingEdit.sessionIndex).toBe(2);
        expect(pendingEdit.inverseOperations).not.toBeNull();
        const retained = yield* Effect.promise(() => node.accept(staged[0]!));
        const other = yield* openDraftReplica('bob');
        expect(
          (yield* Effect.promise(() => node.snapshot())).resources,
        ).toMatchObject([{ id: 'dft_one' }]);
        expect(
          (yield* Effect.promise(() => node.snapshot({ authoritative: true })))
            .resources,
        ).toEqual([]);
        yield* Effect.promise(async () => {
          const before = await other.node.snapshot();
          await expect(other.node.accept(staged[0]!)).rejects.toMatchObject({
            code: 'node-command-identity-mismatch',
          });
          expect(await other.node.snapshot()).toEqual(before);
          expect(await other.node.nextPush()).toBeNull();
        });

        // 2 — The owner checks the private folder and rolls back the draft.
        const system = makeSystem({
          name: 'mail',
          aggregates: { mailbox: { releases: { 1: mailboxV1 } } },
        });
        const harness = yield* makeSystemHarness({ system });
        const { aggregateName, aggregateVersion, aggregateId } = created;
        const address = { aggregateName, aggregateVersion, aggregateId };
        yield* harness.push({
          ...address,
          id: 'cmd_folder',
          origin: 'direct',
          commandName: 'createFolder',
          contractVersion: 1,
          payload: { id: 'fld_bob', ownerId: 'bob' },
        });
        // The folder consumes a position but is private to the owner.
        const genesis = {
          aggregateIndex: 0,
          dispositionChainHash: '0'.repeat(64),
        };
        const folder = {
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
        };
        const empty = { upserted: [], deleted: [] };
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: { from: genesis, through: folder, delta: empty },
            view: aggregateCheckpointView(fixtureView, folder),
            resolutions: [],
          }),
        );
        const { stagingOutcome: _prediction, ...createInput } = created;
        const refused = yield* Effect.exit(
          harness.push({
            ...createInput,
            // Only the backend adds the author's verified policy claims.
            claims: { ...createInput.claims, claims: {} },
            id: 'cmd_create',
            origin: 'session',
            nodeId: retained.nodeId,
            pushIndex: retained.pushIndex,
          }),
        );
        const failure = yield* encodeError(
          Option.getOrThrow(Exit.findErrorOption(refused)),
        );
        expect(failure.code).toBe('operation-row-not-found');
        const drafts = yield* harness.systemApi.executeAggregateQuery({
          ...address,
          query: authorV1.db.findMany(draftV1),
        });
        expect(drafts).toEqual([]);

        // 3 — The edit guard now refuses without consuming its position.
        const through = {
          aggregateIndex: 2,
          dispositionChainHash: '2'.repeat(64),
        };
        const {
          claims,
          nodeIndex: _nodeIndex,
          stagingOutcome: _staging,
          ...originalCreate
        } = staged[0]!;
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: { from: folder, through, delta: empty },
            view: aggregateCheckpointView(fixtureView, through),
            resolutions: [
              {
                ...originalCreate,
                ...through,
                id: 'cmd_create',
                nodeId: retained.nodeId,
                pushIndex: retained.pushIndex,
                identity: Schema.decodeUnknownSync(Schema.JsonObject)(
                  claims.identity,
                ),
                outcome: { _tag: 'Failure', failure, finalizedAt: new Date(1) },
              },
            ],
          }),
        );
        const rejected = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: staged }),
        );
        yield* installAggregateNodeView({
          ...replica,
          installed,
          delivery: { ...rejected, _tag: 'Snapshot', generation: 0 },
        });
        expect(readDrafts()).toEqual([]);
        const [create, pending] = readCommands();
        expect(create).toMatchObject({ aggregateIndex: 2, pushIndex: 1 });
        expect(JSON.parse(create!.failure!)).toEqual(failure);
        expect(pending).toEqual({ ...pendingEdit, inverseOperations: null });
        const refusedEdit = yield* Effect.exit(
          stageAggregateSessionCommandTx(replica.db, {
            ...staging,
            contractName: 'editDraft',
            contract: editDraftV1,
            payload: { subject: 'Too late', link: null },
          }),
        );
        expect(Exit.findErrorOption(refusedEdit)).toMatchObject({
          value: { scope: 'contract', code: 'row-not-found' },
        });
        expect(staged).toHaveLength(2);
        expect(readCommands()).toEqual([create, pending]);
      }).pipe(withIds),
  );

  /*
   * 1. Retain two local commands behind a peer's deletion and restoration.
   * 2. Restore the counter without repeating the allocation evidence.
   */
  it.effect(
    'a Standalone tab keeps refused originals and replays both on the next committed delta',
    () =>
      Effect.gen(function* () {
        const { replica, incrementPair, initial, installed, readReplica } =
          yield* openAggregateOrigin;
        const input = { ...incrementPair, payload: {} };
        yield* stageAggregateSessionCommandTx(replica.db, input);
        yield* stageAggregateSessionCommandTx(replica.db, input);
        const originals = readReplica().commands;
        const local = { ...replica, standalone: true };

        // 1 — Both partial predictions must roll back, including the first write of each.
        const pending = yield* installAggregateNodeView({
          ...local,
          installed,
          delivery: {
            ...initial,
            resources: [first],
            metadata: {
              ...initial.metadata,
              aggregateIndex: 1,
              admittedThroughPushIndex: 1,
              dispositionChainHash: removeSecond.dispositionChainHash,
            },
            nodeIndex: initial.nodeIndex + 5,
            pushIndex: 4,
            outcomeIndex: 1,
            commandCoverage: originals.map(({ sessionIndex, commandName }) => ({
              sessionId,
              sessionIndex,
              commandName,
              nodeId: initial.metadata.nodeId,
              nodeIndex: initial.nodeIndex + sessionIndex + 2,
              pushIndex: sessionIndex + 2,
              resolution: null,
            })),
          },
        });
        expect(readReplica().resources).toMatchObject(rolledBack);
        expect(readReplica().commands).toEqual(
          originals.map(row => ({
            ...row,
            inverseOperations: null,
            nodeId: initial.metadata.nodeId,
            nodeIndex: initial.nodeIndex + row.sessionIndex + 2,
            pushIndex: row.sessionIndex + 2,
          })),
        );

        // 2 — Both retained originals now replay in Session order, exactly once.
        yield* installAggregateNodeView({
          ...local,
          installed: pending,
          delivery: {
            ...initial,
            ...delta,
            afterNodeIndex: initial.nodeIndex + 5,
            nodeIndex: initial.nodeIndex + 6,
            pushIndex: 4,
            outcomeIndex: 2,
            metadata: {
              ...initial.metadata,
              aggregateIndex: 2,
              admittedThroughPushIndex: 2,
              dispositionChainHash: restoreSecond.dispositionChainHash,
            },
            delta: restoreSecond.delta,
          },
        });
        expect(readReplica().resources).toMatchObject(replayed);
        const replay = yield* Effect.forEach(readReplica().commands, row =>
          aggregateSessionRepoDbConfig.tables.commands.decodeRow(row),
        );
        expect(replay[0]?.inverseOperations?.[0]).toMatchObject({
          resourceId: first.id,
          inverseOperation: '{"attributes":{"amount":10}}',
        });
        expect(replay[1]?.inverseOperations).toMatchObject(resumedInverses);
      }).pipe(withIds),
  );

  it.effect(
    'keeps the installed view when a replay refusal also carries a defect',
    () =>
      Effect.gen(function* () {
        const { replica, installed, initial, readReplica } =
          yield* openServiceOrigin;
        const local = {
          ...replica,
          definition: {
            ...replica.definition,
            contracts: { edit: editWithDefectV1 },
          },
        };
        yield* stageServiceSessionCommandTx({
          ...local,
          contract: editWithDefectV1,
          claims: initial.identity.claims,
          payload: {},
        });
        const before = readReplica();
        const refused = yield* Effect.exit(
          installServiceNodeView({
            ...local,
            installed,
            delivery: {
              ...initial,
              resources: [first],
              nodeIndex: 1,
              metadata: {
                ...initial.metadata,
                serviceIndex: 1,
                dispositionChainHash: removeSecond.dispositionChainHash,
              },
            },
          }),
        );
        if (Exit.isSuccess(refused)) {
          throw new Error('A defect cannot retire a prediction');
        }
        expect(refused.cause.reasons).toMatchObject([
          { _tag: 'Fail', error: { code: 'row-not-found' } },
          { _tag: 'Die', defect: cleanupDefect },
        ]);
        expect(readReplica()).toEqual(before);
      }).pipe(withIds),
  );

  it.effect(
    'an authored required read can still refuse a prediction when a row leaves visibility',
    () =>
      Effect.gen(function* () {
        const { replica, installed, initial, readReplica } =
          yield* openServiceOrigin;
        const requireSecond = makeContract({
          definition: defineServiceContract('requireSecond'),
          version: 1,
          payload: {},
          models: { counter: { model: counterV1, fields: [] } },
          failures: { rowNotFound: RowNotFound },
          operations: { update: counterV1.operations.update },
          program: Effect.fn(function* ({ db, operations }) {
            yield* db.findFirstOrThrow(counterV1, {
              where: { id: second.id },
            });
            yield* operations.update({
              resourceId: first.id,
              attributes: { amount: 1 },
            });
          }),
        });
        const definition = {
          ...replica.definition,
          contracts: { requireSecond },
        };
        const input = {
          ...replica,
          definition,
          contract: requireSecond,
          claims: initial.identity.claims,
          payload: {},
        };
        yield* stageServiceSessionCommandTx(input);
        const before = readReplica();
        expect(before.resources[0]).toMatchObject({ amount: 1 });
        yield* installServiceNodeView({
          ...replica,
          definition,
          installed,
          delivery: {
            ...initial,
            ...delta,
            afterNodeIndex: 0,
            nodeIndex: 1,
            metadata: {
              ...initial.metadata,
              serviceIndex: 1,
              dispositionChainHash: removeSecond.dispositionChainHash,
            },
            delta: deletion,
          },
        });
        const after = readReplica();
        expect(after.resources).toMatchObject(rolledBack);
        expect(after.commands).toEqual([
          { ...before.commands[0], inverseOperations: null },
        ]);
        const refused = yield* Effect.exit(stageServiceSessionCommandTx(input));
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { scope: 'contract', code: 'row-not-found' },
        });
        expect(readReplica()).toEqual(after);
      }).pipe(withIds),
  );

  // 1. Stage two edits. 2. Remove a counter. 3. Restore it before B reaches the Node.
  it.effect(
    'Aggregate rolls back both partial predictions and replays each once on restoration',
    () =>
      Effect.gen(function* () {
        const {
          node,
          replica,
          incrementPair,
          attachment,
          initial,
          installed,
          readReplica,
          readNode,
          readProjection,
        } = yield* openAggregateOrigin;
        // 1 — Only A reaches the Node before the deletion.
        const staged: IAggregateNodeCommand[] = [];
        const input = {
          ...incrementPair,
          payload: {},
          onCommandStaged: (command: IAggregateNodeCommand) =>
            staged.push(command),
        };
        yield* stageAggregateSessionCommandTx(replica.db, input);
        yield* stageAggregateSessionCommandTx(replica.db, input);
        const a = staged[0]!;
        const b = staged[1]!;
        const pendingCommands = [a, b];
        const original = readReplica();
        expect(original.resources).toMatchObject([
          { id: first.id, amount: 2 },
          { id: second.id, amount: 9 },
        ]);
        expect(original.commands.map(row => row.inverseOperations)).toEqual([
          expect.any(String),
          expect.any(String),
        ]);
        const retained = yield* Effect.promise(() => node.accept(a));
        const { nodeId, nodeIndex, pushIndex } = retained;
        const active = yield* Effect.promise(() => node.snapshot());
        expect(active.resources).toMatchObject([
          { id: first.id, amount: 1 },
          { id: second.id, amount: 9 },
        ]);

        // 2 — The second update refuses after the first write in each savepoint.
        const deleted = {
          aggregateIndex: 1,
          dispositionChainHash: removeSecond.dispositionChainHash,
        };
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: { aggregateIndex: 0, dispositionChainHash: '0'.repeat(64) },
              through: deleted,
              delta: removeSecond.delta,
            },
            view: aggregateCheckpointView(fixtureView, deleted),
            resolutions: [],
          }),
        );
        const before = yield* Effect.promise(readNode);
        const refused = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands }),
        );
        expect(refused).toMatchObject({
          nodeIndex: nodeIndex + 1,
          pushIndex: 1,
          outcomeIndex: 0,
          state,
          metadata: { aggregateIndex: 1, admittedThroughPushIndex: 0 },
        });
        expect(refused.resources).toEqual([first]);
        expect(readProjection()).toMatchObject(rolledBack);
        expect(refused.commandCoverage).toEqual([
          { ...retained, commandName: 'incrementPair', resolution: null },
          absentB,
        ]);
        const pending = yield* installAggregateNodeView({
          ...replica,
          installed,
          delivery: {
            ...refused,
            ...delta,
            afterNodeIndex: initial.nodeIndex,
            delta: deletion,
          },
        });
        if (pending === 'gap') throw new Error('Expected the deletion');
        const local = readReplica();
        expect(local.resources).toMatchObject(rolledBack);
        expect(local.commands).toEqual([
          {
            ...original.commands[0],
            inverseOperations: null,
            nodeId,
            nodeIndex,
            pushIndex,
          },
          { ...original.commands[1], inverseOperations: null },
        ]);
        expect(yield* Effect.promise(readNode)).toEqual(before);

        // 3 — The Node replays A on 10. The Session replays only B on 11.
        const restored = {
          aggregateIndex: 2,
          dispositionChainHash: restoreSecond.dispositionChainHash,
        };
        yield* Effect.promise(() =>
          node.receiveRange(attachment, {
            range: {
              from: deleted,
              through: restored,
              delta: restoreSecond.delta,
            },
            view: aggregateCheckpointView(fixtureView, restored),
            resolutions: [],
          }),
        );
        const resumed = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands }),
        );
        expect(resumed).toMatchObject({
          nodeIndex: nodeIndex + 2,
          pushIndex: 1,
          outcomeIndex: 0,
          state,
          metadata: { aggregateIndex: 2, admittedThroughPushIndex: 0 },
          resources: [
            { id: first.id, amount: 11 },
            { id: second.id, amount: 9 },
          ],
        });
        const reactivated = yield* installAggregateNodeView({
          ...replica,
          installed: pending,
          delivery: {
            ...resumed,
            ...delta,
            afterNodeIndex: refused.nodeIndex,
            delta: { upserted: resumed.resources, deleted: [] },
            commandCoverage: [],
          },
        });
        if (reactivated === 'gap') throw new Error('Expected the restoration');
        const visible = readReplica();
        expect(visible.metadata).toMatchObject([
          {
            afterNodeIndex: resumed.nodeIndex,
            aggregateIndex: 2,
            dispositionChainHash: restoreSecond.dispositionChainHash,
          },
        ]);
        expect(visible.resources).toMatchObject(replayed);
        expect(visible.commands).toEqual([
          local.commands[0],
          { ...local.commands[1], inverseOperations: expect.any(String) },
        ]);
        const decoded =
          yield* aggregateSessionRepoDbConfig.tables.commands.decodeRow(
            visible.commands[1]!,
          );
        expect(decoded.inverseOperations).toMatchObject(resumedInverses);
        const row = yield* counterV1.table.decodeRow(visible.resources[0]!);
        expect(row.updatedAt).toEqual(decoded.stagingOutcome.completedAt);

        const durable = yield* Effect.promise(readNode);
        expect(durable.commands).toHaveLength(1);
        expect(
          durable.commands.filter(row => row.sessionIndex === a.sessionIndex),
        ).toEqual([before.commands[0]]);
        expect(yield* Effect.promise(() => node.accept(a))).toEqual(retained);
        expect(yield* Effect.promise(readNode)).toEqual(durable);

        // Learning B's real allocation must not apply its prediction twice.
        const retainedB = yield* Effect.promise(() => node.accept(b));
        expect(retainedB).toEqual({
          sessionId,
          sessionIndex: 2,
          nodeId,
          nodeIndex: nodeIndex + 3,
          pushIndex: 2,
        });
        const covered = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [b] }),
        );
        yield* installAggregateNodeView({
          ...replica,
          installed: reactivated,
          delivery: {
            ...covered,
            ...delta,
            afterNodeIndex: resumed.nodeIndex,
            delta: { upserted: covered.resources, deleted: [] },
          },
        });
        expect(readReplica()).toMatchObject({
          commands: [
            local.commands[0],
            {
              ...local.commands[1],
              nodeId,
              nodeIndex: retainedB.nodeIndex,
              pushIndex: 2,
            },
          ],
          resources: visible.resources,
          metadata: [{ afterNodeIndex: retainedB.nodeIndex }],
        });
      }).pipe(withIds),
  );

  // 1. Stage two edits. 2. Remove a counter. 3. Restore it before B reaches the Node.
  it.effect(
    'Service rolls back both partial predictions and replays each once on restoration',
    () =>
      Effect.gen(function* () {
        const {
          node,
          replica,
          incrementPair,
          installed,
          readReplica,
          readNode,
          readProjection,
        } = yield* openServiceOrigin;
        // 1 — Only A reaches the Node before the deletion.
        const { command: a } = yield* stageServiceSessionCommandTx({
          ...incrementPair,
          payload: {},
        });
        const { command: b } = yield* stageServiceSessionCommandTx({
          ...incrementPair,
          payload: {},
        });
        const pendingCommands = [a, b];
        const original = readReplica();
        expect(original.resources).toMatchObject([
          { id: first.id, amount: 2 },
          { id: second.id, amount: 9 },
        ]);
        expect(original.commands.map(row => row.inverseOperations)).toEqual([
          expect.any(String),
          expect.any(String),
        ]);
        const retained = yield* Effect.promise(() => node.accept(a));
        const { nodeId, nodeIndex, pushIndex } = retained;
        const active = yield* Effect.promise(() => node.snapshot());
        expect(active.resources).toMatchObject([
          { id: first.id, amount: 1 },
          { id: second.id, amount: 9 },
        ]);

        // 2 — The second update refuses after the first write in each savepoint.
        yield* Effect.promise(() =>
          node.receiveCommand({ ...removeSecond, serviceIndex: 1 }),
        );
        const before = yield* Effect.promise(readNode);
        const refused = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands }),
        );
        expect(refused).toMatchObject({
          nodeIndex: 2,
          pushIndex: 1,
          outcomeIndex: 0,
          state,
          metadata: { serviceIndex: 1, admittedThroughPushIndex: 0 },
        });
        expect(refused.resources).toEqual([first]);
        expect(readProjection()).toMatchObject(rolledBack);
        expect(refused.commandCoverage).toEqual([
          { ...retained, commandName: 'incrementPair', resolution: null },
          absentB,
        ]);
        const pending = yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: {
            ...refused,
            ...delta,
            afterNodeIndex: 0,
            delta: deletion,
          },
        });
        if (pending === 'gap') throw new Error('Expected the deletion');
        const local = readReplica();
        expect(local.resources).toMatchObject(rolledBack);
        expect(local.commands).toEqual([
          {
            ...original.commands[0],
            inverseOperations: null,
            nodeId,
            nodeIndex,
            pushIndex,
          },
          { ...original.commands[1], inverseOperations: null },
        ]);
        expect(yield* Effect.promise(readNode)).toEqual(before);

        // 3 — The Node replays A on 10. The Session replays only B on 11.
        yield* Effect.promise(() =>
          node.receiveCommand({ ...restoreSecond, serviceIndex: 2 }),
        );
        const resumed = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands }),
        );
        expect(resumed).toMatchObject({
          nodeIndex: 3,
          pushIndex: 1,
          outcomeIndex: 0,
          state,
          metadata: { serviceIndex: 2, admittedThroughPushIndex: 0 },
          resources: [
            { id: first.id, amount: 11 },
            { id: second.id, amount: 9 },
          ],
        });
        const reactivated = yield* installServiceNodeView({
          ...replica,
          installed: pending,
          delivery: {
            ...resumed,
            ...delta,
            afterNodeIndex: 2,
            delta: { upserted: resumed.resources, deleted: [] },
            commandCoverage: [],
          },
        });
        if (reactivated === 'gap') throw new Error('Expected the restoration');
        const visible = readReplica();
        expect(visible.metadata).toMatchObject([
          {
            afterNodeIndex: 3,
            serviceIndex: 2,
            dispositionChainHash: restoreSecond.dispositionChainHash,
          },
        ]);
        expect(visible.resources).toMatchObject(replayed);
        expect(visible.commands).toEqual([
          local.commands[0],
          { ...local.commands[1], inverseOperations: expect.any(String) },
        ]);
        const decoded =
          yield* serviceSessionRepoDbConfig.tables.commands.decodeRow(
            visible.commands[1]!,
          );
        expect(decoded.inverseOperations).toMatchObject(resumedInverses);
        const row = yield* counterV1.table.decodeRow(visible.resources[0]!);
        expect(row.updatedAt).toEqual(decoded.stagingOutcome.completedAt);

        const durable = yield* Effect.promise(readNode);
        expect(durable.commands).toHaveLength(3);
        expect(
          durable.commands.filter(row => row.sessionIndex === a.sessionIndex),
        ).toEqual([before.commands[0]]);
        expect(yield* Effect.promise(() => node.accept(a))).toEqual(retained);
        expect(yield* Effect.promise(readNode)).toEqual(durable);

        // Learning B's real allocation must not apply its prediction twice.
        const retainedB = yield* Effect.promise(() => node.accept(b));
        expect(retainedB).toEqual({
          sessionId,
          sessionIndex: 2,
          nodeId,
          nodeIndex: 4,
          pushIndex: 2,
        });
        const covered = yield* Effect.promise(() =>
          node.snapshot({ pendingCommands: [b] }),
        );
        yield* installServiceNodeView({
          ...replica,
          installed: reactivated,
          delivery: {
            ...covered,
            ...delta,
            afterNodeIndex: 3,
            delta: { upserted: covered.resources, deleted: [] },
          },
        });
        expect(readReplica()).toMatchObject({
          commands: [
            local.commands[0],
            { ...local.commands[1], nodeId, nodeIndex: 4, pushIndex: 2 },
          ],
          resources: visible.resources,
          metadata: [{ afterNodeIndex: 4 }],
        });
      }).pipe(withIds),
  );
});

describe('Replay integrity', () => {
  // The shared delivery check must count retained originals separately from selected finals.
  it.effect.each([
    { _tag: 'Snapshot', resources: [first] },
    { ...delta, afterNodeIndex: 0, delta: deletion },
  ] as const)(
    'rejects a $_tag with no position left for the deletion',
    change =>
      Effect.gen(function* () {
        const { replica, installed, initial, incrementPair, readReplica } =
          yield* openServiceOrigin;
        yield* stageServiceSessionCommandTx({ ...incrementPair, payload: {} });
        const before = readReplica();
        const metadata = {
          ...initial.metadata,
          serviceIndex: 1,
          dispositionChainHash: removeSecond.dispositionChainHash,
        };
        const allocation = {
          sessionId,
          sessionIndex: 1,
          commandName: 'incrementPair',
          nodeId: metadata.nodeId,
          nodeIndex: 1,
          pushIndex: 1,
          resolution: null,
        };
        const refused = yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: {
            ...initial,
            ...change,
            nodeIndex: 1,
            pushIndex: 1,
            metadata,
            commandCoverage: [allocation],
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'session-snapshot-checkpoint-conflict' },
        });
        expect(readReplica()).toEqual(before);
      }).pipe(withIds),
  );

  const coordinates = 'session-staged-coordinate-conflict';
  for (const [field, changed, code] of [
    ['missing Node ID', { nodeId: null }, coordinates],
    ['missing append position', { nodeIndex: null }, coordinates],
    ['missing push position', { pushIndex: null }, coordinates],
    ['zero append position', { nodeIndex: 0 }, coordinates],
    ['zero push position', { pushIndex: 0 }, coordinates],
    ['different producer', { nodeId: 'node_other' }, 'node-epoch-changed'],
  ] as const) {
    it.effect(`refuses a retained original with a ${field}`, () =>
      Effect.gen(function* () {
        const { replica, installed, initial, incrementPair, readReplica } =
          yield* openServiceOrigin;
        yield* stageServiceSessionCommandTx({ ...incrementPair, payload: {} });
        replica.db
          .update(serviceSessionRepoDbConfig.schema.commands)
          .set({
            nodeId: initial.metadata.nodeId,
            nodeIndex: 1,
            pushIndex: 1,
            ...changed,
          })
          .run();
        const before = readReplica();
        const refused = yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: {
            ...initial,
            resources: [first],
            nodeIndex: 1,
            pushIndex: 1,
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(readReplica()).toEqual(before);
      }).pipe(withIds),
    );
  }

  const otherAggregate = makeContract({
    definition: defineAggregateContract('other'),
    version: 1,
    payload: {},
  });
  it.effect.each([
    { name: 'absent', key: 'other' },
    { name: 'misnamed', key: 'incrementPair' },
  ])(
    'Aggregate rolls back installation if a pending contract is $name',
    ({ key }) =>
      Effect.gen(function* () {
        const { replica, installed, initial, incrementPair, readReplica } =
          yield* openAggregateOrigin;
        yield* stageAggregateSessionCommandTx(replica.db, {
          ...incrementPair,
          payload: {},
        });
        const before = readReplica();
        const refused = yield* installAggregateNodeView({
          ...replica,
          installed,
          definition: {
            ...replica.definition,
            contracts: { [key]: otherAggregate },
          },
          delivery: {
            ...initial,
            nodeIndex: initial.nodeIndex + 1,
            resources: [first],
          },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'pending-command-contract-missing' },
        });
        expect(readReplica()).toEqual(before);
      }).pipe(withIds),
  );

  const otherService = makeContract({
    definition: defineServiceContract('other'),
    version: 1,
    payload: {},
  });
  it.effect.each([
    { name: 'absent', key: 'other' },
    { name: 'misnamed', key: 'incrementPair' },
  ])(
    'Service rolls back installation if a pending contract is $name',
    ({ key }) =>
      Effect.gen(function* () {
        const { replica, installed, initial, incrementPair, readReplica } =
          yield* openServiceOrigin;
        yield* stageServiceSessionCommandTx({ ...incrementPair, payload: {} });
        const before = readReplica();
        const refused = yield* installServiceNodeView({
          ...replica,
          installed,
          definition: {
            ...replica.definition,
            contracts: { [key]: otherService },
          },
          delivery: { ...initial, nodeIndex: 1, resources: [first] },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code: 'pending-command-contract-missing' },
        });
        expect(readReplica()).toEqual(before);
      }).pipe(withIds),
  );

  it.effect('keeps both updates when undoing the first one fails', () =>
    Effect.gen(function* () {
      const { replica, installed, initial, incrementPair, readReplica } =
        yield* openServiceOrigin;
      yield* stageServiceSessionCommandTx({ ...incrementPair, payload: {} });
      const { db } = replica;
      const { commands } = serviceSessionRepoDbConfig.schema;
      const retained =
        yield* serviceSessionRepoDbConfig.tables.commands.decodeRow(
          readReplica().commands[0]!,
        );
      const [a, b] = retained.inverseOperations!;
      db.update(commands)
        .set({
          inverseOperations: JSON.stringify([
            { ...a, inverseOperation: 'null' },
            b,
          ]),
        })
        .run();
      const before = readReplica();
      const publish = vi.fn();
      const stop = db.$client.subscribeToTableChanges(publish);
      const refused = yield* installServiceNodeView({
        ...replica,
        installed,
        delivery: {
          ...initial,
          ...delta,
          afterNodeIndex: 0,
          nodeIndex: 1,
          delta: deletion,
        },
      }).pipe(Effect.exit);
      stop();
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'operation-inverse-required' },
      });
      expect(readReplica()).toEqual(before);
      expect(publish).not.toHaveBeenCalled();
    }).pipe(withIds),
  );
});
