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
    ZEROSPIN_AGENT_OWNER?: {
      openOwner(): Promise<
        import('./src/projection/AgentEnrollmentWorker.js').IHostedAgentOwnerRpc
      >;
    };
    ZEROSPIN_AGENT_WORKER: Pick<
      import('./src/projection/AgentEnrollmentWorker.js').AgentEnrollmentWorker,
      'advanceAggregateAgentEnrollment' | 'advanceServiceAgentEnrollment'
    >;
    INSTANCE_ROUTER: Pick<
      import('./src/InstanceRouter.js').InstanceRouter,
      | 'openAggregateAgentProjection'
      | 'openServiceAgentProjection'
      | 'getExternalServiceApi'
    > &
      import('@zerospin/core/systemApi/IReleaseApiGatewayRpc').IInstanceAggregateApiBinding;
    ZEROSPIN_SERVICE_AGENT_NOTIFY?: {
      serviceHistoryAdvanced(serviceIndex: number): Promise<void>;
    };
    ZEROSPIN_HOSTED_DEPLOYMENT_KEY?: string;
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
      checkServiceAgentHistoryAlarm(
        repoName: string,
        versionId: string,
      ): ReturnType<
        import('./src/InstanceWorker.js').default['checkServiceAgentHistoryAlarm']
      >;
      getAcceptedSystemSpec(
        versionId: string,
      ): ReturnType<
        import('./src/InstanceWorker.js').default['getHostedSystemSpec']
      >;
      getInstanceSystemId(): Promise<
        import('@zerospin/core/system/types').ISystemId
      >;
    };
    /** The platform binds this issuer to one Service release in one Instance. */
    ZEROSPIN_HOSTED_RELEASE_RPC?: {
      getInstanceSystemId(): Promise<
        import('@zerospin/core/system/types').ISystemId
      >;
      getReleaseRpc(): Promise<
        Disposable & {
          registerReleaseUse: import('./src/SystemRepo/SystemRepo.js').SystemRepo['registerReleaseUse'];
          releaseReleaseUse: import('./src/SystemRepo/SystemRepo.js').SystemRepo['releaseReleaseUse'];
          registerRepo(
            registration: import('@zerospin/core/system/types').IRepoRegistration & {
              repoType:
                | 'ServiceVersionRepo'
                | 'ServiceVersionChain'
                | 'ServiceVersionArchive';
            },
          ): Promise<
            import('@zerospin/logger').IRpcEnvelope<
              void,
              import('@zerospin/error').IZerospinErrorJson
            >
          >;
          executeCommandsThrough(
            serviceIndex: number,
          ): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['executeCommandsThrough']
          >;
          prepareServiceReplayInput(
            serviceIndex: number,
            commandId: string,
          ): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['prepareServiceReplayInput']
          >;
          beginServiceBranch(): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['beginServiceBranch']
          >;
          readServiceBranchPage(
            cursor:
              | import('./src/resourceBranch/resourceBranch.js').IResourceBranchCursor
              | null,
          ): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['readServiceBranchPage']
          >;
          acknowledgeServiceBranch(
            caughtUpThrough: number,
          ): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['acknowledgeServiceBranch']
          >;
          readPredecessorHistoryPage(
            afterIndex: number,
            maxIndex: number,
          ): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['readPredecessorHistoryPage']
          >;
          readReplayPage(
            afterIndex: number,
            maxIndex?: number,
          ): ReturnType<
            import('./src/ServiceChain/ServiceChain.js').ServiceChain['replayCommandsFanout']['getPage']
          >;
        }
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
