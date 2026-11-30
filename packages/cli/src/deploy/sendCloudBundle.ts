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

export async function sendCloudBundle(url: URL, bundle: ICloudBundle) {
  const body = Buffer.from(JSON.stringify(bundle));
  const sent = createHash('sha256').update(body).digest('hex');
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    redirect: 'error',
  });
  if (!response.ok) {
    throw new Error(
      `Cloud bundle submission failed with HTTP ${response.status}.`,
    );
  }
  const reply: unknown = await response.json();
  const received =
    reply && typeof reply === 'object' && 'sha256' in reply
      ? reply.sha256
      : undefined;
  if (sent !== received) {
    throw new Error(
      `Cloud bundle digest mismatch: sent ${sent}, received ${String(received)}.`,
    );
  }
}
