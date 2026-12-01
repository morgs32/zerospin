import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';

import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';

import type { IDeploymentAgent } from './utils/planAgentWorkers.js';

export interface ICloudBundle {
  systemSpec: ISystemSpec;
  modules: readonly ((IOwnerRelease | IDeploymentAgent) & {
    javascript: string;
  })[];
}

export async function sendCloudBundle(
  url: URL,
  bundle: ICloudBundle,
  secretKey: string,
) {
  const body = Buffer.from(JSON.stringify(bundle));
  const sent = createHash('sha256').update(body).digest('hex');
  const response = await fetch(url, {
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
}
