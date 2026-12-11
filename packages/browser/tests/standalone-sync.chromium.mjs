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
let runId = `standalone-sync-${randomUUID()}`;
const deadline = setTimeout(() => Bun.WebView.closeAll(), 90_000);
try {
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
      name.endsWith('/StandaloneNode/makeStandaloneModelView.js'),
    ),
    'Fixture must include the compiled prototype',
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
  await using _server = await serveBrowserFixture(
    `${url}/index.html`,
    'StandaloneNode fixture',
  );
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
  const visible = async (page, amount, index) => {
    const stop = performance.now() + 6000;
    let state;
    do {
      state = await page.evaluate('globalThis.counter.read()');
      if (
        state.status === 'ready' &&
        state.amount === amount &&
        state.index === index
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
    assert.equal(data.modelOpens, 1);
    assert.equal(data.amount, amount);
    assert.equal(data.modelAmount, amount);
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
  for (const [page, expected] of [
    [first, 8],
    [second, 9],
  ]) {
    const result = await evaluate(page, () =>
      globalThis.fixture.stageAggregateSessionCommand({
        session: globalThis.counter.session,
        contractName: 'increment',
        payload: {},
      }),
    );
    assert.equal(result._tag, 'Success');
    assert.equal(result.success.stagingOutcome.result, expected);
    await Promise.all([
      visible(first, expected, 0),
      visible(second, expected, 0),
    ]);
  }
  const paused = await inspect(second);
  assertCommitted(paused, 7, 0);
  assert.deepEqual(
    paused.commands.map(row => row.pushIndex),
    [1, 2],
  );
  assert.equal(
    (await evaluate(first, () => globalThis.counter.pushNow())).success?.status,
    'pushed',
  );
  await Promise.all([visible(first, 9, 1), visible(second, 9, 1)]);
  const committed = await inspect(first);
  assertCommitted(committed, 8, 1);
  console.log(
    'Two real tabs project 9; first manual push commits 8 at checkpoint 1.',
  );

  await Promise.all([first.close(), second.close()]);
  const replacement = await open();
  await visible(replacement, 9, 1);
  const restored = await inspect(replacement, 'fail-refresh');
  assert.notEqual(restored.generation, committed.generation);
  assert.equal(restored.metadata.nodeId, committed.metadata.nodeId);
  assert.deepEqual(restored.commands, committed.commands);
  assertCommitted(restored, 8, 1);
  assert.equal(
    (await evaluate(replacement, () => globalThis.counter.pushNow())).success
      ?.status,
    'pushed',
  );
  await visible(replacement, 9, 2);
  const final = await inspect(replacement);
  assertCommitted(final, 9, 2);
  assert.equal(final.refreshFaults, 1);
  assert.ok(committed.reads.includes(7) && final.reads.includes(8));
  assert.equal(
    (await evaluate(replacement, () => globalThis.counter.pushNow())).success
      ?.status,
    'empty',
  );
  console.log(
    'Replacement owner restores 8, projects 9, then commits 9 and recovers its one model from a post-commit refresh fault.',
  );
  await replacement.close();

  runId = `standalone-sync-${randomUUID()}`;
  const failing = await open();
  const observer = await open();
  assert.equal(
    (
      await evaluate(failing, () =>
        globalThis.counter.setPushPaused({ pushPaused: true }),
      )
    )._tag,
    'Success',
  );
  const staged = await evaluate(failing, () =>
    globalThis.fixture.stageAggregateSessionCommand({
      session: globalThis.counter.session,
      contractName: 'increment',
      payload: {},
    }),
  );
  assert.equal(staged.success?.stagingOutcome.result, 8);
  await Promise.all([visible(failing, 8, 0), visible(observer, 8, 0)]);
  const before = await inspect(observer, 'fail');
  assertCommitted(before, 7, 0);
  const failed = await evaluate(failing, () => globalThis.counter.pushNow());
  assert.equal(failed._tag, 'Failure');
  assert.equal(failed.failure.code, 'node-persistence-failed');
  assert.equal(failed.failure.extra.sqliteCode & 0xff, 19);
  await Promise.all([visible(failing, 8, 0), visible(observer, 8, 0)]);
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
    'First durable checkpoint write fails; its committed model and command history stay at 7 and checkpoint 0. The same owner retries once and commits 8.',
  );
} finally {
  clearTimeout(deadline);
  Bun.WebView.closeAll();
  await rm(assets, { recursive: true, force: true });
  if (createdPublicDir) {
    await rmdir(publicDir).catch(error => {
      if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
    });
  }
}

// WebView evaluates an expression in the page and waits for its result.
function evaluate(page, fn, argument) {
  return page.evaluate(`(${fn})(${JSON.stringify(argument) ?? ''})`);
}
