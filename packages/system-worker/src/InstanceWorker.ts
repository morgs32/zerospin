import {
  SYSTEM_WORKER_STORAGE_LAYOUT,
  type IOwnerRelease,
} from '@zerospin/core/system/ownerReleaseDeployment';
import type { IRepoRegistration } from '@zerospin/core/system/types';
import { env } from 'cloudflare:workers';

import { readGrantedNamedAggregateApi } from './AggregateVersionRepo/readAggregateApi.js';
import {
  readGrantedAggregateApi,
  readGrantedServiceApi,
} from './InstanceRouter.js';
import type { IHostedReleaseScope } from './SystemRepo/hostedCatalog.js';
import type { IReleaseUseRegistration } from './SystemRepo/releaseUse/releaseUse.js';
import SystemWorker, { configureServingSystemSpec } from './SystemWorker.js';
import { getInstanceSystemId } from './workerConfiguration/getInstanceSystemId.js';

export {
  InstanceRouter,
  AggregateActorChain,
  AggregateActorCommandArchive,
  AggregateActorExposedArchive,
  ServiceActorChain,
  ServiceActorCommandArchive,
  ServiceActorExposedArchive,
  AggregateChain,
  ServiceChain,
  SystemRepo,
} from './SystemWorker.js';

// oxlint-disable-next-line import/no-default-export -- Cloudflare Worker entrypoint.
export default class InstanceWorker extends SystemWorker {
  readGrantedAggregateApi(...args: Parameters<typeof readGrantedAggregateApi>) {
    return readGrantedAggregateApi(...args);
  }

  readGrantedNamedAggregateApi(
    ...args: Parameters<typeof readGrantedNamedAggregateApi>
  ) {
    return readGrantedNamedAggregateApi(...args);
  }

  readGrantedServiceApi(...args: Parameters<typeof readGrantedServiceApi>) {
    return readGrantedServiceApi(...args);
  }

  getInstanceSystemId() {
    return getInstanceSystemId();
  }

  async getHostedBindingProofs(challenge: string) {
    const router = this.env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
    const versionId = this.env.ZEROSPIN_VERSION_METADATA?.id;
    const buildSha256 = this.env.ZEROSPIN_BUILD_SHA256;
    if (!router || !versionId || !buildSha256) {
      throw new Error('Missing hosted Instance identity or routing');
    }
    return {
      versionId,
      buildSha256,
      ZEROSPIN_HOSTED_INSTANCE_ROUTING:
        await router.proveHostedBinding(challenge),
    };
  }

  /** Private dispatch RPC. The Instance deployment key never leaves this Worker. */
  async signHostedBinding(input: {
    challenge: string;
    entrypoint: string;
    scope: {
      instanceScriptName: string;
      release?: object;
      buildSha256?: string;
      installationId?: string;
    };
  }) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential || !/^[a-f0-9-]{36}$/u.test(input.challenge)) {
      throw new Error('Invalid hosted binding challenge');
    }
    // The provisioned scope contains scalar fields and one flat release descriptor.
    const keys = Object.keys({ ...input.scope, ...input.scope.release }).sort();
    const scope = JSON.stringify(input.scope, keys);
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(credential),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const proof = await crypto.subtle.sign(
      'HMAC',
      key,
      encoder.encode(
        JSON.stringify([
          'hosted-binding-v1',
          input.challenge,
          input.entrypoint,
          scope,
        ]),
      ),
    );
    return Array.from(new Uint8Array(proof), byte =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
  }

  registerHostedRepo(
    scope: IHostedReleaseScope,
    registration: IRepoRegistration,
    versionId: string,
  ) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential) throw new Error('Missing hosted registration issuer');
    return this.env.SYSTEM_REPO.getByName('system').registerHostedRepo(
      credential,
      scope,
      registration,
      versionId,
    );
  }

  registerHostedReleaseUse(
    scope: IHostedReleaseScope,
    registration: IReleaseUseRegistration,
    versionId: string,
  ) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential) throw new Error('Missing hosted registration issuer');
    return this.env.SYSTEM_REPO.getByName('system').registerReleaseUse(
      registration,
      { credential, scope, versionId },
    );
  }

  releaseHostedReleaseUse(
    scope: IHostedReleaseScope,
    registration: IReleaseUseRegistration,
    versionId: string,
  ) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential) throw new Error('Missing hosted registration issuer');
    return this.env.SYSTEM_REPO.getByName('system').releaseReleaseUse(
      registration,
      { credential, scope, versionId },
    );
  }

  getHostedSystemSpec(
    scope: IHostedReleaseScope,
    versionId: string,
    subscriber?: IOwnerRelease,
  ) {
    const credential = this.env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!credential) throw new Error('Missing hosted registration issuer');
    return this.env.SYSTEM_REPO.getByName('system').getHostedSystemSpec(
      credential,
      scope,
      versionId,
      subscriber,
    );
  }

  /** Native dispatch RPC for Cloud. The public fetch entrypoint has no deployment route. */
  hostedDeployment(command: unknown) {
    const key = env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
    if (!key) throw new Error('hosted-deployment-unauthorized');
    return env.SYSTEM_REPO.getByName('system').hostedDeployment(key, command);
  }

  static storageLayout = SYSTEM_WORKER_STORAGE_LAYOUT;
  static configureServingSystemSpec = configureServingSystemSpec;
}
