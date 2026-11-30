import type { ISystemId } from '@zerospin/core/system/types';
import { env } from 'cloudflare:workers';

/** Every Worker in the Instance binds the same persistent SystemRepo namespace. */
export function getInstanceSystemId(): ISystemId {
  return `sys_${env.SYSTEM_REPO.idFromName('system').toString()}`;
}

/** A hosted release receives only its scoped issuer, including on cold alarm activation. */
export async function resolveReleaseSystemId(): Promise<ISystemId> {
  return env.ZEROSPIN_HOSTED_RELEASE_RPC
    ? await env.ZEROSPIN_HOSTED_RELEASE_RPC.getInstanceSystemId()
    : getInstanceSystemId();
}
