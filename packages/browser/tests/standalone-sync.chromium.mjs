import { afterAll, beforeAll, beforeEach, describe, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * From the workspace root, build the browser library and its dependencies.
 *   pnpm nx run @zerospin/browser:lib
 * Run this Chromium check alone against the configured Tic-Tac-Toe origin.
 *   pnpm nx run @zerospin/browser:test:standalone-sync
 */
import * as Bun from 'bun';
import { build } from 'esbuild';

import { logFlag, report } from '../../../tests/support/diagnoseRequest.mjs';
import {
  serveBrowserFixture,
  ticTacToeOrigin,
} from '../../../tests/support/serveBrowserFixture.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const publicDir = join(root, 'examples/tic-tac-toe/public');
for (let iteration = 1; iteration <= 3; iteration++) {
  describe('fresh fixture ' + iteration, () => {
    let createdPublicDir, assets, url;
    let runId;
    let openNumber;
    let server;

    beforeEach(() => {
      openNumber = 0;
      runId = `standalone-sync-${randomUUID()}`;
    });

    beforeAll(async () => {
      createdPublicDir = await mkdir(publicDir, { recursive: true });
      assets = await mkdtemp(join(publicDir, 'standalone-sync-'));
      url = `${ticTacToeOrigin}/${basename(assets)}`;
      await mkdir(join(assets, 'dist'));
      const output = await build({
        absWorkingDir: root,
        entryPoints: [
          'packages/browser/tests/standalone-sync.browser.ts',
          'packages/browser/tests/standalone-sync.worker.ts',
        ],
        outdir: join(assets, 'fixture'),
        bundle: true,
        minify: true,
        platform: 'browser',
        format: 'esm',
        target: 'chrome130',
        metafile: true,
      });
      assert.ok(
        Object.keys(output.metafile.inputs).some(name =>
          name.endsWith('/StandaloneNode/StandaloneAggregateNode.js'),
        ),
        'Fixture must include the compiled StandaloneAggregateNode',
      );
      await copyFile(
        join(root, 'packages/browser/dist/sqlite.wasm'),
        join(assets, 'dist/sqlite.wasm'),
      );
      await copyFile(
        join(
          root,
          'packages/core/node_modules/@livestore/wa-sqlite/dist/wa-sqlite.wasm',
        ),
        join(assets, 'fixture/wa-sqlite.wasm'),
      );
      await writeFile(
        join(assets, 'index.html'),
        '<!doctype html><meta charset="utf-8"><title>StandaloneNode fixture</title>',
      );
      server = await serveBrowserFixture(
        `${url}/index.html`,
        'StandaloneNode fixture',
      );
    }, 65_000);
    afterAll(async () => {
      Bun.WebView.closeAll();
      report();
      try {
        await server?.[Symbol.asyncDispose]();
      } finally {
        await rm(assets, { recursive: true, force: true });
        if (createdPublicDir) {
          await rmdir(publicDir).catch(error => {
            if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') {
              throw error;
            }
          });
        }
      }
    });
    const open = async (handle = 'alice') => {
      const page = new Bun.WebView({
        backend: {
          type: 'chrome',
          url: false,
          argv: ['--allow-insecure-localhost', logFlag],
        },
        console,
      });
      const attempt = ++openNumber;
      try {
        await page.navigate(`${url}/index.html`);
        await evaluate(
          page,
          async ({ url, runId, handle, attempt }) => {
            globalThis.fixture = await import(
              `${url}/fixture/standalone-sync.browser.js`
            );
            const failure = globalThis.fixture.observeAttachmentFailure(runId);
            try {
              globalThis.counter = await globalThis.fixture.openCounter(
                runId,
                `${url}/fixture/standalone-sync.worker.js?run=${runId}`,
                handle,
              );
            } catch (error) {
              const detail = await failure.read();
              console.error(
                'Standalone open failed',
                JSON.stringify({ attempt, ...detail }),
              );
              throw error;
            } finally {
              failure.close();
            }
          },
          { url, runId, handle, attempt },
        );
      } catch (error) {
        page.close();
        throw error;
      }
      return page;
    };
    const inspect = (page, action = 'inspect') =>
      evaluate(
        page,
        ({ runId, action }) =>
          new Promise((resolve, reject) => {
            const channel = new BroadcastChannel(
              `standalone-sync-probe:${runId}`,
            );
            const id = crypto.randomUUID();
            const timeout = setTimeout(() => {
              channel.close();
              reject(new Error('Worker probe timed out'));
            }, 6000);
            channel.onmessage = ({ data }) => {
              if (data.id !== id) return;
              clearTimeout(timeout);
              channel.close();
              if (data.error) reject(new Error(data.error));
              else resolve(data);
            };
            channel.postMessage({ id, action });
          }),
        { runId, action },
      );
    const visible = async (page, amount, index, pushIndex) => {
      const stop = performance.now() + 6000;
      let state;
      do {
        state = await page.evaluate('globalThis.counter.read()');
        if (
          state.status === 'ready' &&
          state.amount === amount &&
          state.index === index &&
          (pushIndex === undefined || state.node.pushIndex === pushIndex)
        ) {
          return state;
        }
        await Bun.sleep(25);
      } while (performance.now() < stop);
      assert.fail(
        `Expected ready counter ${amount} at ${index}; saw ${JSON.stringify(state)}`,
      );
    };
    const assertCommitted = (data, amount, index) => {
      assert.equal(data.amount, amount);
      assert.equal(data.metadata.aggregateIndex, index);
      const finals = data.commands.filter(row => row.aggregateIndex !== null);
      assert.equal(finals.length, index);
      const digest = value => createHash('sha256').update(value).digest('hex');
      let hash = digest('zerospin.executed.disposition.v1');
      for (const [i, final] of finals.entries()) {
        assert.equal(final.aggregateIndex, i + 1);
        assert.equal(final.failure, null);
        assert.equal(final.exposedDelta.upserted.length, 1);
        assert.equal(final.exposedDelta.upserted[0].amount, i + 8);
        assert.deepEqual(final.exposedDelta.deleted, []);
        hash = digest(JSON.stringify([hash, i + 1, final.id, 'Success']));
        assert.equal(final.dispositionChainHash, hash);
      }
      assert.equal(data.metadata.dispositionChainHash, hash);
    };

    /*
     * 1. Execute one private increment per tab, rebuilding committed reads after a failed refresh.
     * 2. Reopen with an outstanding original and retry its journal entry.
     */
    test('paused tabs converge after manual execution and reopen without duplicating the next original', async () => {
      // 1 — The first final must leave the second prediction visible once.
      const first = await open();
      const second = await open();
      const initial = await inspect(first);
      assertCommitted(initial, 7, 0);
      assert.equal(
        (
          await evaluate(first, () =>
            globalThis.counter.setPushPaused({ pushPaused: true }),
          )
        )._tag,
        'Success',
      );
      for (const [page, pushIndex, secondAmount] of [
        [first, 1, 7],
        [second, 2, 8],
      ]) {
        const staged = await evaluate(page, () => {
          const result = globalThis.fixture.stageAggregateSessionCommand({
            session: globalThis.counter.session,
            contractName: 'increment',
            payload: {},
          });
          return {
            result,
            amount: globalThis.counter.read().amount,
            journal: globalThis.counter.initialJournal.read().length,
          };
        });
        assert.equal(staged.result.success?.stagingOutcome.result, 8);
        assert.equal(staged.amount, 8);
        assert.equal(staged.journal, 1);
        await Promise.all([
          visible(first, 8, 0, pushIndex),
          visible(second, secondAmount, 0, pushIndex),
        ]);
        const retained = await inspect(page);
        assertCommitted(retained, 7, 0);
        assert.deepEqual(retained.reads, []);
      }
      const paused = await inspect(second, 'fail-refresh');
      assert.deepEqual(
        paused.commands.map(row => row.pushIndex),
        [1, 2],
      );
      assert.equal(
        (await evaluate(first, () => globalThis.counter.pushNow())).success
          ?.status,
        'pushed',
      );
      await Promise.all([visible(first, 8, 1), visible(second, 9, 1)]);
      const committed = await inspect(first);
      assertCommitted(committed, 8, 1);
      assert.equal(committed.metadata.pushPaused, true);
      assert.deepEqual(committed.reads, [7]);
      assert.equal(committed.refreshFaults, 1);
      for (const page of [first, second]) {
        const { node } = await page.evaluate('globalThis.counter.read()');
        assert.equal(node.pushPaused, true);
        assert.equal(node.nodeIndex, 3);
        assert.equal(node.pushIndex, 2);
        assert.equal(node.outcomeIndex, 1);
        assert.equal(node.admittedThroughPushIndex, 1);
        assert.equal(node.uncertainHandoffs, 0);
      }
      assert.equal(
        (await evaluate(second, () => globalThis.counter.pushNow())).success
          ?.status,
        'pushed',
      );
      await Promise.all([visible(first, 9, 2), visible(second, 9, 2)]);
      const final = await inspect(second);
      assertCommitted(final, 9, 2);
      assert.equal(final.metadata.pushPaused, true);
      assert.deepEqual(final.reads, [7, 8]);
      console.log(
        'Two private increments converge at 9 after two manual executions, including a failed post-commit read refresh.',
      );

      // 2 — Simulate a lost acknowledgement by restoring exactly the original journal entry.
      const original = await evaluate(second, () => {
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'increment',
          payload: {},
        });
        return globalThis.counter.initialJournal.read()[0];
      });
      assert.ok(original);
      await Promise.all([visible(first, 9, 2, 3), visible(second, 10, 2, 3)]);
      const pendingRestart = await inspect(second);
      await first.close();
      await evaluate(
        second,
        original => globalThis.counter.initialJournal.write(original),
        original,
      );
      assert.deepEqual(
        await evaluate(second, () => globalThis.counter.initialJournal.read()),
        [original],
      );
      await second.close();
      const replacement = await open();
      await visible(replacement, 9, 2, 3);
      const restored = await inspect(replacement);
      assert.notEqual(restored.generation, pendingRestart.generation);
      assert.equal(restored.metadata.nodeId, pendingRestart.metadata.nodeId);
      assert.deepEqual(restored.commands, pendingRestart.commands);
      assert.deepEqual(restored.reads, []);
      assertCommitted(restored, 9, 2);
      assert.equal(
        (await evaluate(replacement, () => globalThis.counter.pushNow()))
          .success?.status,
        'pushed',
      );
      await visible(replacement, 10, 3);
      const settled = await inspect(replacement);
      assertCommitted(settled, 10, 3);
      assert.deepEqual(settled.reads, [9]);
      assert.equal(settled.commands.length, 6);
      assert.equal(
        (await evaluate(replacement, () => globalThis.counter.pushNow()))
          .success?.status,
        'empty',
      );
      assert.equal(
        await evaluate(
          replacement,
          () => globalThis.counter.initialJournal.read().length,
        ),
        0,
      );
      await replacement.close();
    }, 45_000);

    // Retry the exact original through the peer's journal recovery. Removal
    // acknowledges that the peer installed the repeated resolution.
    function retryJournalEntry(original) {
      const { initialJournal } = globalThis.counter;
      return new Promise(resolve => {
        function installed(event) {
          if (
            event.key?.startsWith(initialJournal.key) &&
            event.newValue === null &&
            event.oldValue === JSON.stringify(original)
          ) {
            globalThis.removeEventListener('storage', installed);
            resolve();
          }
        }
        globalThis.addEventListener('storage', installed);
        initialJournal.write(original);
      });
    }

    function assertRefusal(pending, refused, code) {
      const final = refused.commands.at(-1);
      assert.equal(final.aggregateIndex, 2);
      assert.equal(final.failure.code, code);
      assert.deepEqual(final.exposedDelta, { upserted: [], deleted: [] });
      const hash = createHash('sha256')
        .update(
          JSON.stringify([
            pending.metadata.dispositionChainHash,
            2,
            final.id,
            'Failure',
          ]),
        )
        .digest('hex');
      assert.equal(final.dispositionChainHash, hash);
      assert.equal(refused.metadata.dispositionChainHash, hash);
      assert.equal(refused.metadata.aggregateIndex, 2);
      assert.equal(refused.amount, pending.amount);
      assert.deepEqual(refused.files, pending.files);
      assert.deepEqual(refused.folders, pending.folders);
    }

    /*
     * 1. Refuse every supplied sender, then retain Alice's original without executing it.
     * 2. Restore the pending original under Bob and commit it under Alice's identity.
     * 3. Reopen the committed row without an authentication request.
     */
    for (let round = 0; round < 6; round++) {
      test(
        'standalone retains the bound sender and address across reopen ' +
          round,
        async () => {
          // 1 — Keep the original pending through the first shutdown.
          const page = await open();
          const observed = await evaluate(page, async () => {
            const { session, read, initialJournal, setPushPaused } =
              globalThis.counter;
            await setPushPaused({ pushPaused: true });
            Object.assign(session.identity, { handle: 'mallory' });
            const payload = { id: 'fil_note', amount: 12 };
            const denied = ['alice', 'other', undefined].map(senderUserId => {
              const supplied = { ...payload, senderUserId };
              const result = globalThis.fixture.stageAggregateSessionCommand({
                session,
                contractName: 'createFile',
                payload: supplied,
              });
              return result.failure?.code;
            });
            const before = {
              amount: read().amount,
              journal: initialJournal.read().length,
            };
            const staged = globalThis.fixture.stageAggregateSessionCommand({
              session,
              contractName: 'createFile',
              payload,
            });
            return {
              denied,
              before,
              staged,
              predicted: read().sender,
              identity: session.identity,
              aggregateId: session.aggregateId,
              original: initialJournal.read()[0],
            };
          });
          assert.deepEqual(
            observed.denied,
            Array(3).fill('session-protected-payload-field'),
          );
          assert.deepEqual(observed.before, { amount: 7, journal: 0 });
          assert.equal(observed.staged.success.sessionIndex, 1);
          assert.equal(observed.staged.success.payload.senderUserId, 'alice');
          assert.equal(observed.predicted, 'alice');
          assert.deepEqual(observed.identity, {
            handle: 'alice',
            folder: 'drafts',
          });
          assert.equal(observed.aggregateId, runId);
          assert.equal(observed.original.aggregateId, runId);
          assert.equal(
            JSON.parse(observed.original.payload).senderUserId,
            'alice',
          );
          await visible(page, 12, 0, 1);
          const pending = await inspect(page);
          console.log('first storage', pending.steps.join(' '));
          assert.deepEqual(pending.backendRequests, []);
          assert.deepEqual(
            await page.evaluate('globalThis.fixture.backendRequests'),
            [],
          );
          await page.close();

          // 2 — Check the same producer on a new SharedWorker before executing.
          const replacement = await open('bob');
          await visible(replacement, 7, 0, 1);
          const restored = await inspect(replacement);
          console.log('reopen storage', restored.steps.join(' '));
          assert.notEqual(restored.generation, pending.generation);
          assert.equal(restored.metadata.nodeId, pending.metadata.nodeId);
          assert.equal(restored.metadata.aggregateId, runId);
          assert.deepEqual(restored.commands, pending.commands);
          assert.equal(restored.commands[0].claims.identity.handle, 'alice');
          assert.equal(restored.commands[0].payload, observed.original.payload);
          await evaluate(replacement, () => globalThis.counter.pushNow());
          assert.equal((await visible(replacement, 12, 1)).sender, 'alice');
          const committed = await inspect(replacement);
          assert.equal(committed.sender, 'alice');
          assert.deepEqual(committed.backendRequests, []);
          assert.deepEqual(
            await replacement.evaluate('globalThis.fixture.backendRequests'),
            [],
          );
          await replacement.close();

          // 3 — Read the durable sender without any connection to an identity provider.
          await using reopened = await open();
          assert.equal((await visible(reopened, 12, 1)).sender, 'alice');
          const saved = await inspect(reopened);
          assert.notEqual(saved.generation, committed.generation);
          assert.equal(saved.metadata.nodeId, pending.metadata.nodeId);
          assert.deepEqual(saved.backendRequests, []);
          assert.deepEqual(
            await reopened.evaluate('globalThis.fixture.backendRequests'),
            [],
          );
        },
        45_000,
      );

      const deletionRaces = [
        {
          contractName: 'createFile',
          payload: { id: 'fil_second', amount: 42 },
          folders: [{ id: 'fld_docs' }],
          files: [{ id: 'fil_second' }],
          amount: 43,
          code: 'operation-referential-integrity-failed',
        },
        {
          contractName: 'deleteFolder',
          payload: {},
          folders: [],
          files: [],
          amount: 8,
          code: 'operation-row-not-found',
        },
      ];

      /*
       * 1. Queue A's deletion before B's conflicting edit and independent increment.
       * 2. Execute A and keep only B's increment visible.
       * 3. Interrupt the refusal commit and retry the same original manually.
       * 4. Redeliver the refusal and execute the surviving increment.
       */
      test.each(deletionRaces)(
        'manual retry after a folder deletion refuses $contractName once and preserves the next increment ' +
          round,
        async race => {
          const { contractName, payload, folders, files, amount, code } = race;
          await using first = await open();
          await using second = await open();
          // 1 — Retain all three originals before the first manual execution.
          const pause = await evaluate(first, () =>
            globalThis.counter.setPushPaused({ pushPaused: true }),
          );
          assert.equal(pause._tag, 'Success');
          const deletion = await evaluate(first, () =>
            globalThis.fixture.stageAggregateSessionCommand({
              session: globalThis.counter.session,
              contractName: 'deleteFolder',
              payload: {},
            }),
          );
          assert.equal(deletion._tag, 'Success');
          const before = await visible(second, 7, 0, 1);
          assert.deepEqual(before.folders, [{ id: 'fld_docs' }]);
          const original = await evaluate(
            second,
            ({ contractName, payload }) => {
              const { session, initialJournal } = globalThis.counter;
              const staged = globalThis.fixture.stageAggregateSessionCommand({
                session,
                contractName,
                payload,
              });
              if (staged._tag === 'Failure') throw staged.failure;
              return initialJournal
                .read()
                .find(row => row.sessionId === session.sessionId);
            },
            { contractName, payload },
          );
          assert.ok(original);
          const next = await evaluate(second, () =>
            globalThis.fixture.stageAggregateSessionCommand({
              session: globalThis.counter.session,
              contractName: 'increment',
              payload: {},
            }),
          );
          assert.equal(next.success?.stagingOutcome.result, amount);
          const prediction = await visible(second, amount, 0, 3);
          assert.deepEqual(prediction.files, files);
          assert.deepEqual(prediction.folders, folders);

          // 2 — Only the increment can replay after A deletes the folder.
          const deleted = await evaluate(first, () =>
            globalThis.counter.pushNow(),
          );
          assert.equal(deleted.success?.status, 'pushed');
          await visible(first, 7, 1, 3);
          const afterDeletion = await visible(second, 8, 1, 3);
          assert.deepEqual(afterDeletion.folders, []);
          assert.deepEqual(afterDeletion.files, []);
          assert.deepEqual(afterDeletion.failures, []);
          assert.equal(afterDeletion.node.outcomeIndex, 1);
          const pending = await inspect(second, 'fail');
          assert.equal(pending.amount, 7);
          assert.deepEqual(pending.files, []);
          assert.deepEqual(pending.folders, []);
          assert.equal(pending.commands[1].pushIndex, 2);
          assert.equal(pending.commands[1].sessionId, original.sessionId);
          assert.equal(pending.commands[1].sessionIndex, original.sessionIndex);
          assert.equal(pending.commands[1].commandName, contractName);
          assert.equal(pending.commands.length, 4);
          assert.equal(pending.metadata.aggregateIndex, 1);

          // 3 — The failed checkpoint write must roll back the refusal itself.
          const failed = await evaluate(first, () =>
            globalThis.counter.pushNow(),
          );
          assert.equal(failed.failure?.code, 'node-persistence-failed');
          const retry = await inspect(first, 'recover');
          assert.deepEqual(retry.commands, pending.commands);
          assert.deepEqual(retry.metadata, pending.metadata);
          assert.equal(retry.amount, 7);
          assert.deepEqual(retry.files, []);
          assert.deepEqual((await visible(second, 8, 1)).failures, []);
          const retried = await evaluate(first, () =>
            globalThis.counter.pushNow(),
          );
          assert.equal(retried.success?.status, 'pushed');
          assert.deepEqual((await visible(first, 7, 2)).failures, []);
          const afterRefusal = await visible(second, 8, 2);
          assert.equal(afterRefusal.node.outcomeIndex, 2);
          assert.deepEqual(afterRefusal.failures, [code]);
          const refused = await inspect(second);
          assertRefusal(pending, refused, code);
          assert.equal(refused.commands.at(-1).commandName, contractName);
          assert.equal(refused.metadata.pushPaused, true);

          // 4 — A repeated refusal cannot displace B's valid command.
          await evaluate(second, retryJournalEntry, original);
          const incremented = await evaluate(first, () =>
            globalThis.counter.pushNow(),
          );
          assert.equal(incremented.success?.status, 'pushed');
          for (const page of [first, second]) {
            const state = await visible(page, 8, 3, 3);
            assert.deepEqual(state.failures, page === second ? [code] : []);
            assert.deepEqual(state.files, []);
            assert.deepEqual(state.folders, []);
          }
          const committed = await inspect(second);
          assert.equal(committed.amount, 8);
          assert.equal(committed.metadata.aggregateIndex, 3);
          assert.equal(committed.commands.length, 6);
          assert.equal(committed.commands.at(-1).commandName, 'increment');
          assert.equal(committed.commands.at(-1).failure, null);
        },
        25_000,
      );
    }
    /*
     * 1. Predict distinct file IDs at the same path.
     * 2. Commit A, then resume automatic execution of B.
     * 3. Retry B's handoff and stage another edit on the same Session.
     */
    test('automatic drain reports a duplicate path once to the losing tab', async () => {
      await using first = await open();
      await using second = await open();
      // 1 — Both predictions succeed before the first commit.
      const pause = await evaluate(first, () =>
        globalThis.counter.setPushPaused({ pushPaused: true }),
      );
      assert.equal(pause._tag, 'Success');
      const winner = await evaluate(first, () =>
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'createFile',
          payload: { id: 'fil_first', amount: 12 },
        }),
      );
      assert.equal(winner._tag, 'Success');
      await visible(second, 7, 0, 1);
      const original = await evaluate(second, () => {
        const { session, initialJournal } = globalThis.counter;
        const creation = globalThis.fixture.stageAggregateSessionCommand({
          session,
          contractName: 'createFile',
          payload: { id: 'fil_second', amount: 42 },
        });
        if (creation._tag === 'Failure') throw creation.failure;
        return initialJournal
          .read()
          .find(row => row.sessionId === session.sessionId);
      });
      assert.ok(original);
      const prediction = await visible(second, 42, 0, 2);
      assert.deepEqual(prediction.files, [{ id: 'fil_second' }]);

      // 2 — B hides the duplicate before the Node resolves it.
      const created = await evaluate(first, () => globalThis.counter.pushNow());
      assert.equal(created.success?.status, 'pushed');
      const afterFirst = await visible(second, 12, 1, 2);
      const files = [{ id: 'fil_first' }];
      assert.deepEqual(afterFirst.files, files);
      assert.deepEqual(afterFirst.failures, []);
      assert.equal(afterFirst.node.outcomeIndex, 1);
      const pending = await inspect(second);
      assert.equal(pending.amount, 12);
      assert.deepEqual(pending.files, files);
      assert.equal(pending.commands[1].pushIndex, 2);
      assert.equal(pending.commands[1].sessionId, original.sessionId);
      assert.equal(pending.commands.length, 3);
      const resumed = await evaluate(first, () =>
        globalThis.counter.setPushPaused({ pushPaused: false }),
      );
      assert.equal(resumed._tag, 'Success');
      const code = 'operation-unique-conflict';
      assert.deepEqual((await visible(first, 12, 2)).failures, []);
      assert.deepEqual((await visible(second, 12, 2)).failures, [code]);
      assertRefusal(pending, await inspect(second), code);

      // 3 — Both tabs still agree on A's file after B's next command commits.
      await evaluate(second, retryJournalEntry, original);
      const next = await evaluate(second, () =>
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'increment',
          payload: {},
        }),
      );
      assert.equal(next.success?.stagingOutcome.result, 13);
      for (const page of [first, second]) {
        const state = await visible(page, 13, 3, 3);
        assert.deepEqual(state.failures, page === second ? [code] : []);
        assert.deepEqual(state.files, files);
        assert.deepEqual(state.folders, [{ id: 'fld_docs' }]);
      }
      const committed = await inspect(second);
      assert.equal(committed.amount, 13);
      assert.equal(committed.metadata.aggregateIndex, 3);
      assert.equal(committed.commands.length, 6);
      assert.equal(committed.commands.at(-1).failure, null);
    }, 25_000);

    /**
     * 1. Two tabs move the same file out of the same folder.
     * 2. Committing A makes B's prior folder stale during replay.
     * 3. Executing B rolls back its folder and leaves the next edit runnable.
     */
    test('a stale move rolls back its folder and resolves once in the losing tab', async () => {
      await using first = await open();
      await using second = await open();
      await evaluate(first, () =>
        globalThis.counter.setPushPaused({ pushPaused: true }),
      );
      const created = await evaluate(first, () =>
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'createFile',
          payload: { id: 'fil_note', amount: 7 },
        }),
      );
      assert.equal(created._tag, 'Success');
      await visible(first, 7, 0, 1);
      await evaluate(first, () => globalThis.counter.pushNow());
      await Promise.all([visible(first, 7, 1), visible(second, 7, 1)]);
      for (const [page, destination, position] of [
        [first, 'fld_a', 2],
        [second, 'fld_b', 3],
      ]) {
        const staged = await evaluate(
          page,
          destination =>
            globalThis.fixture.stageAggregateSessionCommand({
              session: globalThis.counter.session,
              contractName: 'archiveFile',
              payload: { destination },
            }),
          destination,
        );
        assert.equal(staged._tag, 'Success');
        const prediction = await visible(page, 7, 1, position);
        assert.ok(prediction.folders.some(row => row.id === destination));
      }

      await evaluate(first, () => globalThis.counter.pushNow());
      const replay = await visible(second, 7, 2, 3);
      assert.deepEqual(replay.failures, []);
      assert.deepEqual(replay.folders.map(row => row.id).sort(), [
        'fld_a',
        'fld_docs',
      ]);

      const refused = await evaluate(first, () => globalThis.counter.pushNow());
      assert.equal(refused.success?.status, 'pushed');
      const code = 'operation-move-precondition-failed';
      assert.deepEqual((await visible(first, 7, 3)).failures, []);
      assert.deepEqual((await visible(second, 7, 3)).failures, [code]);
      const committed = await inspect(second);
      assert.deepEqual(committed.folders.map(row => row.id).sort(), [
        'fld_a',
        'fld_docs',
      ]);
      assert.equal(committed.commands.at(-1).failure.code, code);
      assert.deepEqual(committed.commands.at(-1).exposedDelta, {
        upserted: [],
        deleted: [],
      });

      const next = await evaluate(second, () =>
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'increment',
          payload: {},
        }),
      );
      assert.equal(next.success?.stagingOutcome.result, 8);
      await visible(second, 8, 3, 4);
      await evaluate(first, () => globalThis.counter.pushNow());
      assert.deepEqual((await visible(first, 8, 4)).failures, []);
      assert.deepEqual((await visible(second, 8, 4)).failures, [code]);
    }, 25_000);

    test('journal failure still allows synchronous staging and asynchronous retention', async () => {
      await using failing = await open();
      await using observer = await open();
      assert.equal(
        (
          await evaluate(failing, () =>
            globalThis.counter.setPushPaused({ pushPaused: true }),
          )
        )._tag,
        'Success',
      );
      const staged = await evaluate(failing, () => {
        const write = Storage.prototype.setItem;
        let attempted = false;
        Storage.prototype.setItem = () => {
          attempted = true;
          throw new DOMException('Full', 'QuotaExceededError');
        };
        try {
          const result = globalThis.fixture.stageAggregateSessionCommand({
            session: globalThis.counter.session,
            contractName: 'increment',
            payload: {},
          });
          return {
            amount: globalThis.counter.read().amount,
            attempted,
            result: result.success?.stagingOutcome.result,
          };
        } finally {
          Storage.prototype.setItem = write;
        }
      });
      assert.deepEqual(staged, { attempted: true, amount: 8, result: 8 });
      await Promise.all([
        visible(failing, 8, 0, 1),
        visible(observer, 7, 0, 1),
      ]);
      const retained = await inspect(observer);
      assertCommitted(retained, 7, 0);
      assert.equal(retained.commands.length, 1);
    }, 25_000);

    /*
     * 1. Roll back a checkpoint write and retry the pending original.
     * 2. Reset with an outstanding peer edit and try the old controls.
     * 3. Refuse a second reset and finish the surviving edit.
     */
    test('a failed write retries on the same producer and only a committed reset retires it', async () => {
      await using failing = await open();
      await using observer = await open();
      assert.equal(
        (
          await evaluate(failing, () =>
            globalThis.counter.setPushPaused({ pushPaused: true }),
          )
        )._tag,
        'Success',
      );
      // 1 — Advancing the checkpoint fails after writing the counter.
      const staged = await evaluate(failing, () =>
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'increment',
          payload: {},
        }),
      );
      assert.equal(staged.success?.stagingOutcome.result, 8);
      await Promise.all([
        visible(failing, 8, 0, 1),
        visible(observer, 7, 0, 1),
      ]);
      const before = await inspect(observer, 'fail');
      assertCommitted(before, 7, 0);
      const failed = await evaluate(failing, () =>
        globalThis.counter.pushNow(),
      );
      assert.equal(failed._tag, 'Failure');
      assert.equal(failed.failure.code, 'node-persistence-failed');
      assert.equal(failed.failure.extra.sqliteCode & 0xff, 19);
      await Promise.all([visible(failing, 8, 0), visible(observer, 7, 0)]);
      const retry = await inspect(observer, 'recover');
      assert.equal(retry.generation, before.generation);
      assertCommitted(retry, 7, 0);
      assert.deepEqual(retry.commands, before.commands);
      assert.deepEqual(retry.metadata, before.metadata);
      assert.equal(
        (await evaluate(failing, () => globalThis.counter.pushNow())).success
          ?.status,
        'pushed',
      );
      await Promise.all([visible(failing, 8, 1), visible(observer, 8, 1)]);
      const recovered = await inspect(failing);
      assertCommitted(recovered, 8, 1);
      assert.equal(recovered.generation, before.generation);
      assert.equal(
        (await evaluate(failing, () => globalThis.counter.pushNow())).success
          ?.status,
        'empty',
      );
      console.log(
        'The failed checkpoint write leaves the counter at 7 and the checkpoint at 0. The same owner retries once and commits 8.',
      );

      // 2 — The observer still holds the retired producer's allocated original.
      const pending = await evaluate(observer, () => {
        const staged = globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'increment',
          payload: {},
        });
        [globalThis.original] = globalThis.counter.initialJournal.read();
        return staged;
      });
      assert.equal(pending.success?.stagingOutcome.result, 9);
      await Promise.all([
        visible(failing, 8, 1, 2),
        visible(observer, 9, 1, 2),
      ]);
      await evaluate(failing, () => globalThis.counter.session.reset());
      await Promise.all([visible(failing, 7, 0), visible(observer, 7, 0)]);
      const reset = await inspect(observer);
      assert.notEqual(reset.metadata.nodeId, recovered.metadata.nodeId);
      assert.equal(reset.metadata.pushPaused, true);
      assert.deepEqual(reset.commands, []);
      assertCommitted(reset, 7, 0);
      await evaluate(observer, () => {
        const { initialJournal } = globalThis.counter;
        if (!globalThis.original || initialJournal.read().length !== 0) {
          throw new Error(
            'Installed allocation did not clear the original journal entry',
          );
        }
        // A delayed write to the old journal must stay outside the new producer.
        initialJournal.write(globalThis.original);
      });
      const next = await evaluate(observer, () =>
        globalThis.fixture.stageAggregateSessionCommand({
          session: globalThis.counter.session,
          contractName: 'increment',
          payload: {},
        }),
      );
      assert.equal(next.success?.stagingOutcome.result, 8);
      await Promise.all([
        visible(failing, 7, 0, 1),
        visible(observer, 8, 0, 1),
      ]);
      const stale = await evaluate(observer, async () => [
        await globalThis.counter.pushNow(),
        await globalThis.counter.setPushPaused({ pushPaused: false }),
      ]);
      assert.deepEqual(
        stale.map(result => result.failure?.code),
        ['standalone-capability-stale', 'standalone-capability-stale'],
      );

      // 3 — Rollback keeps the peer's edit bound to the same producer.
      const beforeReset = await inspect(observer, 'fail-reset');
      assertCommitted(beforeReset, 7, 0);
      assert.equal(beforeReset.commands.length, 1);
      assert.equal(beforeReset.metadata.pushPaused, true);
      await evaluate(observer, () => {
        globalThis.readPauseBeforeReset =
          globalThis.counter.controls().getPushPaused;
      });
      const rejected = await evaluate(
        failing,
        async runId => {
          const { session } = globalThis.counter;
          const failure = globalThis.fixture.observeAttachmentFailure(runId);
          try {
            await session.reset();
          } catch (error) {
            const state = session.store.getState();
            return {
              code: error.code,
              stored: state.failure?.code,
              status: state.status,
              detail: await failure.read(),
            };
          } finally {
            failure.close();
          }
        },
        runId,
      );
      assert.deepEqual(rejected, {
        code: 'node-persistence-failed',
        stored: 'node-persistence-failed',
        status: 'failed',
        detail: { generation: beforeReset.generation, phase: 'owner.reset' },
      });
      assert.equal(
        (await evaluate(observer, () => globalThis.readPauseBeforeReset()))
          .failure?.code,
        'standalone-capability-stale',
      );
      await evaluate(observer, async () => {
        const stop = performance.now() + 6000;
        while (
          globalThis.counter.read().status !== 'ready' ||
          (await globalThis.counter.controls().getPushPaused()).success !== true
        ) {
          if (performance.now() > stop) {
            throw new Error('Peer did not reattach');
          }
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      });
      await visible(observer, 8, 0);
      const afterReset = await inspect(observer);
      assert.deepEqual(afterReset.metadata, beforeReset.metadata);
      assert.deepEqual(afterReset.commands, beforeReset.commands);
      assert.equal(
        (
          await evaluate(observer, () =>
            globalThis.counter.controls().pushNow(),
          )
        ).success?.status,
        'pushed',
      );
      await visible(observer, 8, 1);
      assertCommitted(await inspect(observer), 8, 1);
      assert.equal(
        await evaluate(observer, () => {
          const { initialJournal } = globalThis.counter;
          const count = initialJournal.read().length;
          initialJournal.remove(globalThis.original);
          return count;
        }),
        1,
      );
    }, 45_000);

    // WebView evaluates an expression in the page and waits for its result.
    function evaluate(page, fn, argument) {
      return page.evaluate(`(${fn})(${JSON.stringify(argument) ?? ''})`);
    }
  });
}
