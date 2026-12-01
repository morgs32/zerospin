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
) {
  const body = Buffer.from(JSON.stringify(bundle));
  const sent = createHash('sha256').update(body).digest('hex');
  const response = await fetch(deployUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + secretKey,
    },
    body,
    redirect: 'error',
  }).catch(() => {
    throw new Error(
      'Cloud bundle submission failed before receiving a response.',
    );
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    const safe =
      /^(?:Instance Worker installation unconfirmed\.|Installed Instance Worker requires a runtime upgrade\.|Unsupported bundle version\. Accepted: [0-9, ]+|(?:SYSTEM_REPO|AGGREGATE_CHAIN|SERVICE_CHAIN) expected [a-zA-Z0-9_/-]+, observed [a-zA-Z0-9_/-]+)$/.test(
        detail,
      ) && !/(?:sk_|pk_|Bearer )/.test(detail);
    if (safe) throw new Error(detail);
    throw new Error(
      `Cloud bundle submission failed with HTTP ${response.status}.`,
    );
  }
  const reply: unknown = await response.json().catch(() => null);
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
