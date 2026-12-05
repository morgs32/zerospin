import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';

import type { IDeploymentAgent } from './utils/planAgentWorkers.js';

export interface ICloudBundle {
  bundleVersion: number;
  systemSpec: ISystemSpec;
  modules: readonly ((IOwnerRelease | IDeploymentAgent) & {
    javascript: string;
  })[];
}

export async function sendCloudBundle(
  deployUrl: URL,
  bundle: ICloudBundle,
  secretKey: string,
  attemptId: string,
) {
  const body = Buffer.from(JSON.stringify(bundle));
  const sent = createHash('sha256').update(body).digest('hex');
  const options: RequestInit = {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': attemptId,
      Authorization: 'Bearer ' + secretKey,
    },
    body,
    redirect: 'manual',
  };
  // Cloud may have accepted the first POST even when the reply was lost.
  const submit = async () => {
    const response = await fetch(deployUrl, options);
    if (!response.ok) return { response, reply: undefined };
    const reply: unknown = await response.json().catch((error: unknown) => {
      if (error instanceof SyntaxError) return undefined;
      throw error;
    });
    return { response, reply };
  };
  const { response, reply } = await submit()
    .catch(submit)
    .catch(() => {
      throw new Error(
        'Cloud bundle submission failed before receiving a response.',
      );
    });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    if (
      response.status === 422 &&
      (/^Unsupported bundle version\. Accepted: [0-9, ]+$/.test(detail) ||
        detail === 'Upgrade the Zerospin CLI and redeploy.')
    ) {
      throw new Error('Upgrade the Zerospin CLI and redeploy.');
    }
    const safe =
      /^(?:Instance Worker installation unconfirmed\.|Cloudflare rejected the Instance Worker upload \(HTTP (?:400|401|403|413|422)\)\.|Installed Instance Worker requires a runtime upgrade\.|(?:SYSTEM_REPO|AGGREGATE_CHAIN|SERVICE_CHAIN) expected [a-zA-Z0-9_/-]+, observed [a-zA-Z0-9_/-]+)$/.test(
        detail,
      ) && !/(?:sk_|pk_|Bearer )/.test(detail);
    if (safe) throw new Error(detail);
    throw new Error(
      `Cloud bundle submission failed with HTTP ${response.status}.`,
    );
  }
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
  if (
    !reply ||
    typeof reply !== 'object' ||
    !('installation' in reply) ||
    reply.installation !== 'verified'
  ) {
    throw new Error('Cloud did not verify the Instance Worker installation.');
  }
}
