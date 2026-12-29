/**
 * Bindings-only `Cloudflare.Env` augmentation maintained alongside
 * `system-worker/wrangler.jsonc`. Admin and other downstream packages can
 * reference it without pulling in the generated runtime declarations, which
 * would collide on `declare class DOMException` and other globals with the
 * consumer's own worker-configuration.d.ts.
 *
 * `wrangler types` runs with `--include-env=false`; when the Wrangler binding
 * configuration changes, update the non-namespace fields here and
 * system IDORepoNamespaces in src/SystemRepo/registerRepo/systemRepoNamespaces.ts.
 */
declare namespace Cloudflare {
  interface Env extends IDORepoNamespaces {
    ZEROSPIN_HOSTED_DEPLOYMENT_KEY?: string;
    ZEROSPIN_AGENT_OWNER?: import('./src/projection/AgentEnrollmentWorker.js').IHostedAgentOwnerRpc;
    INSTANCE_ROUTER: Pick<
      import('./src/InstanceRouter.js').InstanceRouter,
      | 'deliverAggregateAgentProjection'
      | 'deliverServiceAgentProjection'
      | 'readExternalServiceApi'
    > &
      import('@zerospin/core/systemApi/IReleaseApiGatewayRpc').IInstanceAggregateApiBinding;
    ZEROSPIN_SYSTEM_ID?: import('@zerospin/core/system/types').ISystemId;
    ZEROSPIN_BUILD_SHA256?: string;
    ZEROSPIN_HOSTED_REGISTRATION?: {
      registerReleaseUse(
        registration: import('./src/SystemRepo/releaseUse/releaseUse.js').IReleaseUseRegistration,
        versionId: string,
      ): ReturnType<
        import('./src/InstanceWorker.js').default['registerHostedReleaseUse']
      >;
      releaseReleaseUse(
        registration: import('./src/SystemRepo/releaseUse/releaseUse.js').IReleaseUseRegistration,
        versionId: string,
      ): ReturnType<
        import('./src/InstanceWorker.js').default['releaseHostedReleaseUse']
      >;
      registerRepo(
        registration: import('@zerospin/core/system/types').IRepoRegistration,
        versionId: string,
      ): ReturnType<
        import('./src/InstanceWorker.js').default['registerHostedRepo']
      >;
      getAcceptedSystemSpec(
        versionId: string,
        subscriber?: import('@zerospin/core/system/ownerReleaseDeployment').IOwnerRelease,
      ): ReturnType<
        import('./src/InstanceWorker.js').default['getHostedSystemSpec']
      >;
      getInstanceSystemId(): Promise<
        import('@zerospin/core/system/types').ISystemId
      >;
    };
    ZEROSPIN_DEV_STARTUP_SPEC_HASH?: string;
    ZEROSPIN_SYSTEM_NAME?: string;
    ZEROSPIN_SYSTEM_SPEC_HASH?: string;
    ZEROSPIN_DEPLOYMENT_BOOTSTRAP?: boolean;
    ZEROSPIN_STORAGE_LAYOUT?: string;
    ZEROSPIN_TELEMETRY?: unknown;
    ZEROSPIN_ENVIRONMENT: 'dev' | 'production';
    ZEROSPIN_LOCAL_DEVELOPMENT?: 'true';
    ZEROSPIN_DEV_HISTORY?: string;
    ZEROSPIN_PUBLISHABLE_KEY?: string;
    ZEROSPIN_SECRET_KEY?: string;
    ZEROSPIN_VERSION_METADATA?: { id: string };
  }
}
