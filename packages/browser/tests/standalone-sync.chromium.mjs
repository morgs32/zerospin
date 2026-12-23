import { afterAll, beforeAll, beforeEach, test } from 'bun:test';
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

import {
  serveBrowserFixture,
  ticTacToeOrigin,
} from './browser/serveBrowserFixture.mjs';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const publicDir = join(root, 'examples/tic-tac-toe/public');
const createdPublicDir = await mkdir(publicDir, { recursive: true });
const assets = await mkdtemp(join(publicDir, 'standalone-sync-'));
const url = `${ticTacToeOrigin}/${basename(assets)}`;
let runId;
let server;

beforeEach(() => {
  runId = `standalone-sync-${randomUUID()}`;
});

beforeAll(async () => {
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
  try {
    await server?.[Symbol.asyncDispose]();
  } finally {
    await rm(assets, { recursive: true, force: true });
    if (createdPublicDir) {
      await rmdir(publicDir).catch(error => {
        if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
      });
    }
  }
});
const open = async () => {
  const page = new Bun.WebView({
    backend: {
      type: 'chrome',
      url: false,
      argv: ['--allow-insecure-localhost'],
    },
    console,
  });
  await page.navigate(`${url}/index.html`);
  await evaluate(
    page,
    async ({ url, runId }) => {
      globalThis.fixture = await import(
        `${url}/fixture/standalone-sync.browser.js`
      );
      globalThis.counter = await globalThis.fixture.openCounter(
        runId,
        `${url}/fixture/standalone-sync.worker.js?run=${runId}`,
      );
    },
    { url, runId },
  );
  return page;
};
const inspect = (page, action = 'inspect') =>
  evaluate(
    page,
    ({ runId, action }) =>
      new Promise((resolve, reject) => {
        const channel = new BroadcastChannel(`standalone-sync-probe:${runId}`);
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
      return;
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
    (await evaluate(first, () => globalThis.counter.pushNow())).success?.status,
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
    (await evaluate(replacement, () => globalThis.counter.pushNow())).success
      ?.status,
    'pushed',
  );
  await visible(replacement, 10, 3);
  const settled = await inspect(replacement);
  assertCommitted(settled, 10, 3);
  assert.deepEqual(settled.reads, [9]);
  assert.equal(settled.commands.length, 6);
  assert.equal(
    (await evaluate(replacement, () => globalThis.counter.pushNow())).success
      ?.status,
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
  await Promise.all([visible(failing, 8, 0, 1), visible(observer, 7, 0, 1)]);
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
  await Promise.all([visible(failing, 8, 0, 1), visible(observer, 7, 0, 1)]);
  const before = await inspect(observer, 'fail');
  assertCommitted(before, 7, 0);
  const failed = await evaluate(failing, () => globalThis.counter.pushNow());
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
  await Promise.all([visible(failing, 8, 1, 2), visible(observer, 9, 1, 2)]);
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
  await Promise.all([visible(failing, 7, 0, 1), visible(observer, 8, 0, 1)]);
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
  await assert.rejects(
    evaluate(failing, () => globalThis.counter.session.reset()),
  );
  assert.equal(
    (await evaluate(observer, () => globalThis.readPauseBeforeReset())).failure
      ?.code,
    'standalone-capability-stale',
  );
  await evaluate(observer, async () => {
    const stop = performance.now() + 6000;
    while (
      globalThis.counter.read().status !== 'ready' ||
      (await globalThis.counter.controls().getPushPaused()).success !== true
    ) {
      if (performance.now() > stop) throw new Error('Peer did not reattach');
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  });
  await visible(observer, 8, 0);
  const afterReset = await inspect(observer);
  assert.deepEqual(afterReset.metadata, beforeReset.metadata);
  assert.deepEqual(afterReset.commands, beforeReset.commands);
  assert.equal(
    (await evaluate(observer, () => globalThis.counter.controls().pushNow()))
      .success?.status,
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
