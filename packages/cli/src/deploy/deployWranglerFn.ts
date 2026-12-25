import {
  isZerospinError,
  makeZerospinError,
  prettyUnknownFailure,
  ZerospinErrorJsonSchema,
} from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';

import { DeployedZerospin } from './DeployedZerospin.js';
import { awaitSystemRepoVersion } from './utils/awaitSystemRepoVersion.js';
import { bootstrapRecord } from './utils/bootstrapRecord.js';
import { loadDeploymentProject } from './utils/loadDeploymentProject.js';
import { openDeploymentCloudflare } from './utils/openDeploymentCloudflare.js';
import { openWranglerDeploymentWorkspace } from './utils/openWranglerDeploymentWorkspace.js';
import { agentWorkerName } from './utils/planAgentWorkers.js';
import { prepareAgentWorker } from './utils/prepareAgentWorker.js';
import { prepareSystemWorkerCandidate } from './utils/prepareSystemWorkerCandidate.js';
import { promoteSystemWorkerUpdate } from './utils/promoteSystemWorkerUpdate.js';
import { readWorkerDeployment } from './utils/readWorkerDeployment.js';
import { readWorkerVersionBindings } from './utils/readWorkerVersionBindings.js';
import { resolveDeploymentAccount } from './utils/resolveDeploymentAccount.js';
import { runWranglerCommand } from './utils/runWranglerCommand.js';
import { stageSystemWorkerUpdate } from './utils/stageSystemWorkerUpdate.js';
import {
  canResumeSystemPromotion,
  matchesSystemTrafficIntent,
  systemTrafficRecord,
} from './utils/systemTrafficRecord.js';
import { uploadInitialSystemWorker } from './utils/uploadInitialSystemWorker.js';
import { verifyServingSystem } from './utils/verifyServingSystem.js';
import { verifySystemWorkerCandidate } from './utils/verifySystemWorkerCandidate.js';
import { writeSystemWorkerTraffic } from './utils/writeSystemWorkerTraffic.js';

function progress(milestone: string, message: string) {
  process.stdout.write(milestone + ' · ' + message + '\n');
}

/*
 * The self-hosted CLI coordinates Cloudflare traffic and SystemRepo readiness. Each
 * can advance before the CLI sees a reply, so retries reconcile the recorded
 * deployment with the serving version.
 *
 * 1. Identify the project and recovery files.
 * 2. Reconcile interrupted traffic changes.
 * 3. Verify the incumbent or bootstrap.
 * 4. Prepare or recover the promoted candidate.
 * 5. Accept the verified version and initialize owners.
 * 6. Confirm serving state and close recovery.
 */
export const deployWranglerFn = makeFn('deployWranglerFn')(
  function* () {
    // 1 — Generating missing keys ends this invocation before any upload.
    // Bootstrap and traffic records belong to this project and account.
    const loaded = yield* loadDeploymentProject();
    if (loaded.kind === 'keysRequired') return loaded.result;
    const project = loaded.project;
    const { systemName } = project.systemSpec;
    const workerName = project.generatedConfig.name;
    if (
      !/^[a-z][a-z0-9-]*$/.test(systemName) ||
      workerName.length > 63 ||
      workerName !== `${project.instanceId}--${systemName}-zerospin`
    ) {
      return yield* makeZerospinError({
        code: 'zerospin-worker-name-invalid',
        message:
          'System name ' +
          JSON.stringify(systemName) +
          ' must produce a valid Cloudflare Worker name ending in -zerospin.',
      });
    }
    const fiber = yield* Effect.fiber;
    const interrupt = () => {
      process.exitCode = 1;
      Effect.runFork(Fiber.interrupt(fiber));
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    for (const signal of signals) process.on(signal, interrupt);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const signal of signals) process.off(signal, interrupt);
      }),
    );

    const workspace = yield* openWranglerDeploymentWorkspace(project);
    const accountId = yield* resolveDeploymentAccount(workspace);
    const recovery = bootstrapRecord(workspace, accountId);
    const traffic = systemTrafficRecord(workspace, accountId);
    const savedBootstrap = yield* recovery.read;
    const bootstrapPending =
      savedBootstrap !== undefined && savedBootstrap.versionId === undefined;
    if (bootstrapPending) workspace.runId = savedBootstrap.runId;
    progress('Deployment ' + workspace.runId, workerName);

    let promotedVersion: string | undefined;
    return yield* Effect.scoped(
      Effect.gen(function* () {
        // 2 — Resume only a matching promotion. An unexplained serving deployment
        // must be inspected before another traffic write.
        const priorTraffic = yield* traffic.read;
        const observed = yield* readWorkerDeployment(workspace);
        let deployment = observed.deployment;
        if (
          priorTraffic &&
          !matchesSystemTrafficIntent(deployment, priorTraffic)
        ) {
          if (
            canResumeSystemPromotion(
              deployment,
              priorTraffic,
              project.systemSpec.hash,
            )
          ) {
            yield* verifyServingSystem({ workspace, deployment, priorTraffic });
            deployment = yield* writeSystemWorkerTraffic(
              workspace,
              traffic,
              priorTraffic,
            );
          } else {
            return yield* makeZerospinError({
              code: 'zerospin-system-traffic-write-pending',
              message:
                'Cloudflare has not confirmed ' +
                priorTraffic.message +
                ' for ' +
                workerName +
                '. Observed deployment: ' +
                (deployment?.id ?? 'none') +
                '. Recovery record: ' +
                traffic.file +
                '.',
            });
          }
        }
        if (savedBootstrap?.versionId && observed.workerAbsent) {
          return yield* makeZerospinError({
            code: 'zerospin-deployment-changed',
            message:
              workerName +
              ' previously served bootstrap ' +
              savedBootstrap.versionId +
              ' but is now absent. Check Cloudflare before restarting the first deploy.',
          });
        }

        // 3 — A first deploy may need to recover a lost upload reply. Check the
        // actual serving System and retained catalog before preparing
        // releases.
        const firstDeploy =
          savedBootstrap !== undefined || observed.workerAbsent;
        const uploadOrRecover = observed.workerAbsent || bootstrapPending;
        deployment = uploadOrRecover
          ? yield* uploadInitialSystemWorker(
              workspace,
              accountId,
              recovery,
              bootstrapPending,
            )
          : deployment;
        const serving = yield* verifyServingSystem({
          workspace,
          deployment,
          priorTraffic,
        });
        if (serving.bootstrap && !firstDeploy) {
          return yield* makeZerospinError({
            code: 'zerospin-bootstrap-record-missing',
            message:
              'Cloudflare is serving bootstrap version ' +
              serving.versionId +
              '. Resume from the laptop project that saved its upload record.',
          });
        }
        if (
          (uploadOrRecover && !serving.bootstrap) ||
          (serving.bootstrap &&
            savedBootstrap?.versionId !== undefined &&
            serving.versionId !== savedBootstrap.versionId)
        ) {
          return yield* makeZerospinError({
            code: 'zerospin-bootstrap-version-mismatch',
            message:
              'Serving version ' +
              serving.versionId +
              ' did not match the verified initial upload.',
          });
        }
        progress(
          serving.bootstrap ? 'Bootstrap verified' : 'Serving System verified',
          'Deployment ' +
            serving.deployment.id +
            ', version ' +
            serving.versionId +
            '.',
        );
        progress('Preflight passed', 'Retained SystemSpec is compatible.');
        const reviewed = {
          systemId: serving.systemId,
          incumbentSpecHash: serving.incumbentSystemSpec?.hash ?? null,
          acceptedOwnerReleases: serving.acceptedOwnerReleases,
        };

        // 4 — A resumed promotion must recover its original bindings. A new
        // promotion records the prepared pins before they are needed for
        // recovery.
        const { candidate, promotion, agents, preparation } = yield* Effect.gen(
          function* () {
            if (priorTraffic?.phase === 'promote') {
              const preparation = priorTraffic.preparation;
              if (
                !preparation ||
                preparation.specHash !== project.systemSpec.hash
              ) {
                return yield* makeZerospinError({
                  code: 'zerospin-system-traffic-record-invalid',
                  message:
                    'Restore the System declaration used for the interrupted promotion before retrying.',
                });
              }
              promotedVersion = serving.versionId;
              const bindings = yield* readWorkerVersionBindings(
                workspace,
                serving.versionId,
              );
              const agents = yield* Effect.forEach(preparation.agents, saved =>
                Effect.gen(function* () {
                  if (
                    saved.scriptName !==
                    agentWorkerName(
                      project.instanceId,
                      project.systemSpec.systemName,
                      saved.agent,
                    )
                  ) {
                    return yield* makeZerospinError(
                      'zerospin-system-traffic-record-invalid',
                    );
                  }
                  const worker = yield* prepareAgentWorker({
                    workspace,
                    servingBindings: bindings,
                    plan: { ...saved, added: false },
                  });
                  return yield* worker.stage({
                    incumbent: yield* worker.provision,
                    services: [],
                    recovery: saved,
                  });
                }),
              );
              return {
                candidate: { workerName, versionId: serving.versionId },
                promotion: serving.deployment,
                agents,
                preparation: { ...preparation, reviewed },
              };
            }
            const prepared = yield* prepareSystemWorkerCandidate({
              workspace,
              serving,
            });
            const candidate = yield* stageSystemWorkerUpdate(
              workspace,
              serving.deployment,
              traffic,
            );
            const preparation = {
              reviewed,
              specHash: project.systemSpec.hash,
              ownerReleases: prepared.ownerPins,
              namespaces: prepared.namespaces,
              agents: prepared.agents.map(agent => agent.preparation),
            };
            const promotion = yield* promoteSystemWorkerUpdate({
              workspace,
              candidate,
              record: traffic,
              preparation,
            });
            promotedVersion = candidate.versionId;
            return {
              candidate,
              promotion,
              agents: prepared.agents,
              preparation,
            };
          },
        );
        progress(
          'Candidate promoted',
          'Deployment ' +
            promotion.id +
            ', version ' +
            candidate.versionId +
            '.',
        );

        // 5 — Traffic alone cannot prove readiness. Wait for SystemRepo to execute
        // the accepted version before activating Agent Workers.
        const systemApi = yield* verifySystemWorkerCandidate({
          workspace,
          candidate,
          preparation,
        });
        yield* systemApi.acceptSystemSpec({
          expectedVersionId: candidate.versionId,
          reviewed,
        });
        progress(
          'SystemSpec accepted',
          'SystemRepo accepted version ' + candidate.versionId + '.',
        );
        yield* awaitSystemRepoVersion(systemApi, candidate);
        yield* Effect.forEach(agents, agent => agent.activate, {
          discard: true,
        });
        yield* systemApi
          .initialize({ expectedVersionId: candidate.versionId })
          .pipe(
            Effect.mapError(cause =>
              makeZerospinError({
                code: 'zerospin-deployment-readiness-failed',
                message:
                  'SystemApi.initialize failed after promoting ' +
                  workerName +
                  ' version ' +
                  candidate.versionId +
                  '.',
                cause: prettyUnknownFailure(cause),
              }),
            ),
          );

        // 6 — Verify deployment identity again after initialization and first
        // ingress. On uncertainty leave the run records available for
        // inspection.
        const finalDeployment = (yield* readWorkerDeployment(workspace))
          .deployment;
        if (finalDeployment?.id !== promotion.id) {
          return yield* makeZerospinError({
            code: 'zerospin-deployment-changed',
            message:
              'Cloudflare changed deployment ' +
              promotion.id +
              ' during initialization.',
          });
        }
        yield* Effect.forEach(agents, agent => agent.verifyServing, {
          discard: true,
        });
        if (firstDeploy) {
          yield* runWranglerCommand(workspace, ['triggers', 'deploy'], {
            writesCloudflare: true,
          });
          const cloudflare = yield* openDeploymentCloudflare(
            workspace,
            accountId,
          );
          yield* Effect.tryPromise({
            try: async signal => {
              const { enabled, previews_enabled } =
                await cloudflare.readIngress(signal);
              if (!enabled || previews_enabled) {
                throw new Error(
                  'Expected workers.dev enabled and preview URLs disabled.',
                );
              }
            },
            catch: cause =>
              makeZerospinError({
                code: 'zerospin-first-deploy-ingress-unverified',
                message:
                  'Could not verify public ingress for ' + workerName + '.',
                cause: prettyUnknownFailure(cause),
              }),
          });
          const publicDeployment = (yield* readWorkerDeployment(workspace))
            .deployment;
          if (publicDeployment?.id !== promotion.id) {
            return yield* makeZerospinError({
              code: 'zerospin-deployment-changed',
              message:
                'Cloudflare changed deployment ' +
                promotion.id +
                ' during the public cutover.',
            });
          }
          yield* recovery.clear;
        }
        yield* traffic.clear;
        progress(
          'Live',
          workerName +
            ' version ' +
            candidate.versionId +
            ' is verified and initialized.',
        );
        return DeployedZerospin.make({
          data: {
            workerName,
            versionId: candidate.versionId,
            zerospinPublishableKey: project.keys.publishableKey,
          },
        });
      }),
    ).pipe(
      Effect.onExit(exit =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit)) return;
          if (promotedVersion || workspace.pendingCloudflareWrites.size > 0) {
            progress(
              'Recovery required',
              'Inspect Cloudflare for run ' +
                workspace.runId +
                (promotedVersion
                  ? ', promoted version ' + promotedVersion
                  : '') +
                '.',
            );
          }
        }),
      ),
    );
  },
  Effect.scoped,
  Effect.mapError(cause => {
    if (isZerospinError(cause)) return cause;
    if (Schema.is(ZerospinErrorJsonSchema)(cause)) {
      return makeZerospinError<typeof cause.code>(cause);
    }
    return makeZerospinError({
      code: 'zerospin-deployment-failed',
      message: 'Deployment failed.',
      cause: prettyUnknownFailure(cause),
    });
  }),
);
