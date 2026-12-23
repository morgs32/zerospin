import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import * as NodeFileSystem from '@effect/platform-node-shared/NodeFileSystem';
import * as NodePath from '@effect/platform-node-shared/NodePath';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';
import { config as loadEnv } from 'dotenv';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

import { compileWorker } from './compileWorker.js';
import { loadZerospinProject } from './loadZerospinConfigFn.js';
import { sendCloudBundle, type ICloudBundle } from './sendCloudBundle.js';
import {
  selectedAgentRelease,
  selectedAgents,
} from './utils/planAgentWorkers.js';
import { compileAgentWorker } from './utils/writeAgentWorkerEntrypoint.js';
import { makeOwnerReleaseEntrypoint } from './utils/writeOwnerReleaseEntrypoint.js';

const require = createRequire(import.meta.url);

export function getCloudDeployUrl() {
  const base = process.env['ZEROSPIN_API_URL'] ?? 'https://api.zerospin.dev';
  return new URL('deploy', base.endsWith('/') ? base : base + '/');
}

/*
 * The hosted CLI submits one SystemSpec and the executable modules it describes.
 * Cloud owns installation and reports the result for this attempt.
 *
 * 1. Resolve the project and attempt identity.
 * 2. Compile each owner release.
 * 3. Compile selected Agents.
 * 4. Submit and dispose of the build directory.
 */
export const deployCloud = Effect.fn('deployCloud')(function* (props: {
  cwd: string;
  progress?: (message: string) => void;
}) {
  const { cwd, progress } = props;
  // 1 — Keep the same attempt ID across transport retries of the assembled bundle.
  const attemptId = randomUUID();
  loadEnv({
    path: [path.join(cwd, '.env.local'), path.join(cwd, '.env')],
    quiet: true,
  });
  const secretKey = process.env['ZEROSPIN_SECRET_KEY'];
  if (!secretKey?.trim()) {
    return yield* makeZerospinError({
      code: 'deploy-invalid-config',
      message: 'Set ZEROSPIN_SECRET_KEY before deploying to Cloud.',
    });
  }
  const { config, agentReleases, ownerReleases } = yield* loadZerospinProject({
    cwd,
    resolveReleaseSources: true,
  }).pipe(Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)));
  return yield* Effect.tryPromise({
    try: async () => {
      const deployUrl = getCloudDeployUrl();
      const systemSpec = Schema.decodeUnknownSync(SystemSpecSchema)(
        makeSystemSpec({ system: config.system }),
      );
      const agents = selectedAgents(systemSpec);
      const root = path.join(cwd, '.wrangler', 'zerospin');
      await fs.mkdir(root, { recursive: true });
      const directory = await fs.mkdtemp(path.join(root, 'cloud-'));
      try {
        // 2 — An owner module binds exactly one release. Keep the binding name
        // tied to the release used in the portable registry.
        const modules: ICloudBundle['modules'][number][] = [];
        for (const owner of ownerReleases) {
          const family =
            'aggregateName' in owner.release ? 'Aggregate' : 'Service';
          const workerName = getOwnerReleaseBindingName(owner.release);
          const entrypoint = path.join(directory, workerName + '.js');
          await fs.writeFile(
            entrypoint,
            makeOwnerReleaseEntrypoint({
              ...owner,
              frameworkMain: require.resolve(
                '@zerospin/owner-release-worker/' + family + 'ReleaseWorker',
              ),
              host: { systemName: systemSpec.systemName },
            }),
            { mode: 0o600 },
          );
          modules.push({
            ...owner.release,
            javascript: await compileWorker({
              projectDirectory: cwd,
              entrypoint,
              workerName,
            }),
          });
        }

        // 3 — Use the active Agent selection and its exact owner even if the
        // System also contains older owner releases.
        for (const agent of agents) {
          const aggregate = 'aggregateName' in agent;
          const workerName = [
            aggregate ? 'aggregate' : 'service',
            aggregate ? agent.aggregateName : agent.serviceName,
            agent.agentName,
          ].join('--');
          const selection = selectedAgentRelease(systemSpec, agent);
          if (!selection) {
            throw new Error('Missing selection for ' + workerName);
          }
          const javascript = await compileAgentWorker({
            directory: cwd,
            agent: selection,
            agentReleases,
            ownerReleases,
            workerName,
            entrypoint: path.join(directory, workerName + '.js'),
          });
          modules.push({ ...selection, javascript });
        }

        // 4 — Stop following the attempt on interrupt. Cloud continues accepted work.
        const stopped = new globalThis.AbortController();
        const interrupt = () => stopped.abort();
        process.on('SIGINT', interrupt);
        process.on('SIGTERM', interrupt);
        try {
          return await sendCloudBundle(
            deployUrl,
            { bundleVersion: 3, systemSpec, modules },
            secretKey,
            attemptId,
            progress,
            stopped.signal,
          );
        } catch (error) {
          if (stopped.signal.aborted) {
            throw new Error(`Deployment attempt ${attemptId} interrupted.`);
          }
          throw error;
        } finally {
          process.off('SIGINT', interrupt);
          process.off('SIGTERM', interrupt);
        }
      } finally {
        await fs.rm(directory, { recursive: true, force: true });
      }
    },
    catch: cause =>
      makeZerospinError({
        code: 'zerospin-cloud-deployment-failed',
        message: prettyUnknownFailure(cause),
      }),
  });
});
