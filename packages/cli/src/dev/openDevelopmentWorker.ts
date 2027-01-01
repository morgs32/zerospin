import { execFile, fork } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  makeZerospinError,
  prettyUnknownFailure,
  type IAnyError,
} from '@zerospin/error';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import type { loadDevelopmentProject } from './loadDevelopmentProject.js';

interface IDevelopmentOwnerBundle {
  directory: string;
  retained: boolean;
}

export interface IDevelopmentWorkerWorkspace {
  configPaths: string[];
  ownerBundles?: ReadonlyMap<string, IDevelopmentOwnerBundle>;
  persistPath: string;
  environment: NodeJS.ProcessEnv;
}

const run = promisify(execFile);
const readReadyMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      event: Schema.Literal('DEV_SERVER_READY'),
      port: Schema.Number,
    }),
  ),
);

async function buildDevelopmentWorker({
  configPath,
  ownerBundle,
  cwd,
  environment,
  signal,
  wranglerBinPath,
}: {
  configPath: string;
  ownerBundle: IDevelopmentOwnerBundle | undefined;
  cwd: string;
  environment: NodeJS.ProcessEnv;
  signal: AbortSignal;
  wranglerBinPath: string;
}) {
  const config: unknown = JSON.parse(await fs.readFile(configPath, 'utf8'));
  if (
    typeof config !== 'object' ||
    config === null ||
    !('main' in config) ||
    typeof config.main !== 'string'
  ) {
    throw new Error('Generated Wrangler configuration has no entrypoint.');
  }
  const filename = path.parse(config.main).name + '.js';
  let outDir = ownerBundle?.directory;
  if (!ownerBundle?.retained) {
    const parent = path.dirname(outDir ?? configPath);
    if (ownerBundle) await fs.mkdir(parent, { recursive: true, mode: 0o700 });
    const staged = await fs.mkdtemp(path.join(parent, 'bundle-'));
    try {
      await run(
        process.execPath,
        [
          wranglerBinPath,
          'deploy',
          '--dry-run',
          '--config',
          configPath,
          '--outdir',
          staged,
        ],
        { cwd, env: environment, signal, maxBuffer: 8 * 1024 * 1024 },
      );
      await fs.access(path.join(staged, filename));
      // The catalog can accept the pin as soon as Workerd starts. Publish all
      // its executable modules together before exposing that executable.
      if (ownerBundle) {
        signal.throwIfAborted();
        await fs.rename(staged, ownerBundle.directory);
        if (signal.aborted) {
          await fs.rm(ownerBundle.directory, { recursive: true, force: true });
          signal.throwIfAborted();
        }
      }
      outDir = ownerBundle?.directory ?? staged;
    } finally {
      if (staged !== outDir) {
        await fs.rm(staged, { recursive: true, force: true });
      }
    }
  }
  if (!outDir) throw new Error('Missing local Worker bundle directory.');
  const main = path.join(outDir, filename);
  await fs.writeFile(
    configPath,
    JSON.stringify({
      ...config,
      main,
      base_dir: outDir,
      no_bundle: true,
      minify: false,
      find_additional_modules: true,
    }),
    { mode: 0o600 },
  );
}

/** Build one configuration snapshot before starting the shared local Workerd. */
export const openDevelopmentWorker = Effect.fn('openDevelopmentWorker')(
  function* (
    project: Effect.Success<ReturnType<typeof loadDevelopmentProject>>,
    workspace: IDevelopmentWorkerWorkspace,
    stopped: Deferred.Deferred<void, IAnyError>,
    mode: 'serving' | 'bootstrap' = 'serving',
  ) {
    const { cwd, port, wranglerBinPath } = project;
    const { configPaths, ownerBundles, environment, persistPath } = workspace;
    yield* Effect.forEach(
      configPaths,
      configPath =>
        Effect.tryPromise({
          try: signal =>
            buildDevelopmentWorker({
              configPath,
              ownerBundle: ownerBundles?.get(configPath),
              cwd,
              environment,
              signal,
              wranglerBinPath,
            }),
          catch: cause =>
            makeZerospinError({
              code: 'zerospin-dev-worker-build-failed',
              message: `Could not build the local Worker for ${path.basename(configPath)}.`,
              cause: prettyUnknownFailure(cause),
            }),
        }),
      { concurrency: 2, discard: true },
    ).pipe(
      Effect.onError(() => {
        if (!ownerBundles) return Effect.void;
        // No serving Workerd has opened yet, so none of these new pins can be accepted.
        return Effect.promise(() =>
          Promise.all(
            [...ownerBundles.values()]
              .filter(bundle => !bundle.retained)
              .map(bundle =>
                fs.rm(bundle.directory, { recursive: true, force: true }),
              ),
          ),
        ).pipe(Effect.ignoreCause);
      }),
    );

    const failure = (cause: unknown) =>
      makeZerospinError({
        code: 'zerospin-dev-wrangler-failed',
        message: 'Could not run the local Workers.',
        cause: prettyUnknownFailure(cause),
      });
    const ready = yield* Deferred.make<string>();
    yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const child = fork(
            wranglerBinPath,
            [
              'dev',
              '--local',
              '--no-show-interactive-dev-session',
              '--ip',
              '127.0.0.1',
              '--port',
              String(mode === 'bootstrap' ? 0 : (port ?? 0)),
              '--persist-to',
              persistPath,
              ...(mode === 'bootstrap' ? ['--log-level', 'error'] : []),
              ...configPaths.flatMap(configPath => ['--config', configPath]),
            ],
            {
              cwd,
              env: environment,
              execArgv: [],
              stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
            },
          );
          const closed = new Promise<void>(resolve =>
            child.once('close', () => resolve()),
          );
          let reportedReady = false;
          child.on('message', message => {
            if (typeof message !== 'string') return;
            const result = readReadyMessage(message);
            if (Option.isNone(result)) return;
            const readyPort = result.value.port;
            if (
              !Number.isInteger(readyPort) ||
              readyPort < 1 ||
              readyPort > 65_535
            ) {
              return;
            }
            reportedReady = true;
            Deferred.doneUnsafe(
              ready,
              Effect.succeed(`http://127.0.0.1:${readyPort}`),
            );
          });
          child.on('error', error =>
            Deferred.doneUnsafe(stopped, Effect.fail(failure(error))),
          );
          child.once('exit', (code, signal) => {
            // Closing the scoped bootstrap lets startup continue with the serving Workers.
            if (child.killed) return;
            Deferred.doneUnsafe(
              stopped,
              code === 0 && reportedReady && mode === 'serving'
                ? Effect.void
                : Effect.fail(failure(`Wrangler exited: ${signal ?? code}`)),
            );
          });
          return { child, closed };
        },
        catch: failure,
      }),
      ({ child, closed }) =>
        Effect.promise(async () => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGTERM');
          }
          await closed;
        }),
    );
    return yield* Deferred.await(ready).pipe(
      Effect.timeoutOrElse({
        duration: '90 seconds',
        orElse: () =>
          Effect.fail(
            makeZerospinError({
              code: 'zerospin-dev-wrangler-not-ready',
              message:
                'Wrangler did not report readiness for the local Workers.',
            }),
          ),
      }),
    );
  },
);
