import {
  getOwnerReleaseBindingName,
  OwnerReleaseSchema,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { bindRepoNamespace } from '../makeDORepo/bindRepoNamespace.js';
import type { IRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';

import type { IOwnerReleaseWorkerBinding } from './ownerReleaseWorkerBindings.js';
import './hostedInstanceRouting.js';
import '../SystemRepo/registerRepo/systemRepoNamespaces.js';

/** Use a namespace only for its own release. Remote operations close over the key locally. */
export function bindReleaseRepoNamespace<
  KEY extends IOwnerRelease,
  BINDING extends keyof Cloudflare.IDORepoNamespaces,
  REMOTE,
  WORKER = IOwnerReleaseWorkerBinding,
>(
  names: IRepoNameUtils<KEY>,
  namespace: BINDING,
  operations: (worker: WORKER, key: KEY) => REMOTE,
  resolve: (
    binding: ReturnType<typeof getOwnerReleaseBindingName>,
  ) => WORKER | undefined,
) {
  const local = bindRepoNamespace(names, namespace);
  return Effect.fn('getReleaseRepo')(function* ({ key }: { key: KEY }) {
    const bindingName = getOwnerReleaseBindingName(key);
    if (isLocalRelease(namespace, bindingName)) return yield* local({ key });
    const worker = resolve(bindingName);
    if (!worker) {
      return yield* Effect.die(
        new Error('Missing owner release binding ' + bindingName),
      );
    }
    return operations(worker, key);
  });
}

const decodeRelease = Schema.decodeUnknownOption(OwnerReleaseSchema);
export function isLocalRelease(
  namespace: keyof Cloudflare.IDORepoNamespaces,
  bindingName: ReturnType<typeof getOwnerReleaseBindingName>,
) {
  const localRelease: unknown = Reflect.get(env, 'ZEROSPIN_OWNER_RELEASE');
  if (env[namespace] === undefined) return false;
  if (localRelease === undefined) return true;
  const local = decodeRelease(localRelease);
  return (
    Option.isSome(local) &&
    getOwnerReleaseBindingName(local.value) === bindingName
  );
}

export function ownerWorker(
  binding: ReturnType<typeof getOwnerReleaseBindingName>,
) {
  return env[binding] ?? env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
}
export function serviceWorker(
  binding: ReturnType<typeof getOwnerReleaseBindingName>,
) {
  return env.ZEROSPIN_HOSTED_SERVICE_DISPATCH ?? ownerWorker(binding);
}
