import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemId } from '@zerospin/core/system/types';
import { env } from 'cloudflare:workers';

/** Every Worker in the Instance binds the same persistent SystemRepo namespace. */
export function getInstanceSystemId(): ISystemId {
  if (env.ZEROSPIN_HOSTED_REGISTRATION) {
    if (!env.ZEROSPIN_SYSTEM_ID) {
      throw new Error('Hosted release requires its Instance identity');
    }
    return env.ZEROSPIN_SYSTEM_ID;
  }
  return `sys_${env.SYSTEM_REPO.idFromName('system').toString()}`;
}

/** A hosted release receives only its scoped issuer, including on cold alarm activation. */
export async function resolveReleaseSystemId(): Promise<ISystemId> {
  if (env.ZEROSPIN_HOSTED_REGISTRATION) {
    return env.ZEROSPIN_HOSTED_REGISTRATION.getInstanceSystemId();
  }
  return env.ZEROSPIN_HOSTED_RELEASE_RPC
    ? await env.ZEROSPIN_HOSTED_RELEASE_RPC.getInstanceSystemId()
    : getInstanceSystemId();
}

/** Read provider version metadata alongside the release declared by the executing bundle. */
export function getHostedReleaseIdentity<R extends IOwnerRelease>(release: R) {
  const buildSha256 = env.ZEROSPIN_BUILD_SHA256;
  const versionId = env.ZEROSPIN_VERSION_METADATA?.id;
  if (!buildSha256 || !/^[a-f0-9]{64}$/u.test(buildSha256) || !versionId) {
    throw new Error('Missing hosted release identity');
  }
  return { release, buildSha256, versionId };
}
