import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

export interface ICloudBundle {
  bundleVersion: 3;
  systemSpec: ISystemSpec;
  modules: readonly (IOwnerRelease & {
    javascript: string;
  })[];
}

const progressMessages = {
  accepted: 'accepted.',
  workerVerified: 'verified the Instance Worker.',
  awaitingReadiness: 'is waiting for readiness.',
};
const DeploymentIdSchema = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/),
);
const readDeployment = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      attemptId: Schema.String,
      status: Schema.Literals([
        'accepted',
        'workerVerified',
        'awaitingReadiness',
      ]),
    }),
    Schema.Struct({
      attemptId: Schema.String,
      status: Schema.Literals(['activated', 'reused']),
      deploymentId: DeploymentIdSchema,
      servingDeploymentId: DeploymentIdSchema,
    }),
    Schema.Struct({
      attemptId: Schema.String,
      status: Schema.Literals(['failed', 'superseded']),
      reason: Schema.NonEmptyString,
    }),
  ]),
);

/** Unknown provider diagnostics may contain credentials. */
function deploymentFailure(detail: string, secretKey: string) {
  const allowed = [
    /^Cannot register Aggregate [a-z0-9-]+\. This System instance reserved that name for a Service\.$/,
    /^Cannot register Service [a-z0-9-]+\. This System instance reserved that name for an Aggregate\.$/,
    /^The submitted executables differ from the accepted pins for this SystemSpec\.$/,
    /^Cannot initialize (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d*\. Historical command adaptation failed\.$/,
    /^Cannot change accepted release (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d*\. Bump its version\.$/,
    /^The provider rejected (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d* \(HTTP (?:400|401|403|413|422)\)\.$/,
    /^Cloudflare rejected the Instance Worker upload \(HTTP (?:400|401|403|413|422)\)\.$/,
    /^Cannot deploy (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d* with external Service read [a-zA-Z0-9_-]+ to Service [a-z0-9-]+@[1-9]\d*\. The executable for (?:Aggregate|Service) [a-z0-9-]+@[1-9]\d* predates invocation-bound Service reads\.$/,
    /^Installed Instance Worker requires a runtime upgrade\.$/,
  ];
  if (
    !detail.includes(secretKey) &&
    allowed.some(pattern => pattern.test(detail))
  ) {
    return detail;
  }
  return undefined;
}

async function rejectSubmission(
  response: Response,
  bundle: ICloudBundle,
  secretKey: string,
) {
  const { status } = response;
  const detail = await response.text().catch(() => '');
  if (status === 503 && detail === 'Upgrade Cloud and redeploy.') {
    throw new Error(detail);
  }
  if (status === 422) {
    const versions =
      /^Unsupported bundle version\. Accepted: (\d+(?:, \d+)*)$/.exec(
        detail,
      )?.[1];
    if (
      versions
        ?.split(', ')
        .every(version => Number(version) < bundle.bundleVersion)
    ) {
      throw new Error('Upgrade Cloud and redeploy.');
    }
    if (versions || detail === 'Upgrade the Zerospin CLI and redeploy.') {
      throw new Error('Upgrade the Zerospin CLI and redeploy.');
    }
  }
  const reason = deploymentFailure(detail, secretKey);
  throw new Error(
    reason || `Cloud bundle submission failed with HTTP ${status}.`,
  );
}

/** Retry a lost reply once with the same request. Once accepted, only GET can be retried. */
async function readResponse(url: URL, options: RequestInit, failure: string) {
  async function read() {
    const response = await fetch(url, options);
    if (!response.ok) return { response, reply: undefined };
    const reply: unknown = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
    return { response, reply };
  }
  try {
    return await read();
  } catch {
    options.signal?.throwIfAborted();
    return read().catch(() => {
      throw new Error(failure);
    });
  }
}

function checkProgress(
  reply: unknown,
  sent: string,
  attemptId: string,
  status: number,
) {
  const received =
    reply && typeof reply === 'object' && 'sha256' in reply
      ? reply.sha256
      : undefined;
  if (typeof received !== 'string' || !/^[a-f0-9]{64}$/.test(received)) {
    throw new Error('Cloud bundle receipt is missing a valid SHA-256 digest.');
  }
  if (sent !== received) {
    throw new Error(`Cloud bundle digest mismatch: sent ${sent}.`);
  }
  const progress = readDeployment(reply);
  if (Option.isSome(progress) && progress.value.attemptId === attemptId) {
    const pending = progress.value.status in progressMessages;
    if (status === (pending ? 202 : 200)) return progress.value;
  }
  throw new Error('Cloud did not confirm this deployment is serving.');
}

export async function sendCloudBundle(
  deployUrl: URL,
  bundle: ICloudBundle,
  secretKey: string,
  attemptId: string,
  progress?: (message: string) => void,
  signal?: AbortSignal,
) {
  const body = Buffer.from(JSON.stringify(bundle));
  const sent = createHash('sha256').update(body).digest('hex');
  const authorization = { Authorization: 'Bearer ' + secretKey };
  const request: RequestInit = {
    redirect: 'manual',
    headers: authorization,
    signal,
  };
  let { response, reply } = await readResponse(
    deployUrl,
    {
      ...request,
      method: 'POST',
      body,
      headers: {
        ...authorization,
        'Content-Type': 'application/json',
        'Idempotency-Key': attemptId,
      },
    },
    `Cloud bundle submission failed before receiving a response for deployment attempt ${attemptId}.`,
  );
  if (!response.ok) await rejectSubmission(response, bundle, secretKey);

  const attempt = 'Deployment attempt ' + attemptId;
  const url = new URL(deployUrl);
  url.pathname += '/' + encodeURIComponent(attemptId);
  let previous: string | undefined;
  for (;;) {
    const result = checkProgress(reply, sent, attemptId, response.status);
    if ('deploymentId' in result) {
      if (result.deploymentId !== result.servingDeploymentId) {
        throw new Error(
          `${attempt} was replaced. A different deployment is serving.`,
        );
      }
      if (
        result.deploymentId.includes(secretKey) ||
        /sk_|pk_|bearer/i.test(result.deploymentId)
      ) {
        throw new Error('Cloud did not confirm this deployment is serving.');
      }
      return result.deploymentId;
    }
    if ('reason' in result) {
      if (result.status === 'superseded') {
        throw new Error(
          `${attempt} was superseded. A newer deployment is serving.`,
        );
      }
      const reason = deploymentFailure(result.reason, secretKey);
      throw new Error(
        `${attempt} failed. ${reason || 'Cloud could not activate this deployment.'}`,
      );
    }
    if (previous !== result.status) {
      progress?.(`${attempt} ${progressMessages[result.status]}`);
      previous = result.status;
    }
    await sleep(1000, undefined, { signal });
    ({ response, reply } = await readResponse(
      url,
      request,
      `Could not read the status of deployment attempt ${attemptId}.`,
    ));
    if (!response.ok) {
      throw new Error(
        `Could not read the status of deployment attempt ${attemptId} (HTTP ${response.status}).`,
      );
    }
  }
}
