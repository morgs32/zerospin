import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import type { Effect } from 'effect';

import type { AggregateActorVersionRepo } from '../AggregateActorVersionRepo/AggregateActorVersionRepo.js';
import type { aggregateActorVersionRepoNameUtils } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import type { authenticateAggregate } from '../AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.js';
import type { AggregateVersionArchive } from '../AggregateVersionArchive/AggregateVersionArchive.js';
import type { aggregateVersionArchiveNameUtils } from '../AggregateVersionArchive/aggregateVersionArchiveName.js';
import type { AggregateVersionChain } from '../AggregateVersionChain/AggregateVersionChain.js';
import type { aggregateVersionChainNameUtils } from '../AggregateVersionChain/aggregateVersionChainName.js';
import type { aggregateVersionRepoNameUtils } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import type {
  IAggregateOriginalCommandSubscriber,
  IAggregateVersionRepo,
} from '../AggregateVersionRepo/types.js';
import type { ServiceActorVersionRepo } from '../ServiceActorVersionRepo/ServiceActorVersionRepo.js';
import type { serviceActorVersionRepoNameUtils } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import type { admitService } from '../ServiceApi/admit/admitService/admitService.js';
import type { ServiceVersionArchive } from '../ServiceVersionArchive/ServiceVersionArchive.js';
import type { serviceVersionArchiveNameUtils } from '../ServiceVersionArchive/serviceVersionArchiveName.js';
import type { ServiceVersionChain } from '../ServiceVersionChain/ServiceVersionChain.js';
import type { serviceVersionChainNameUtils } from '../ServiceVersionChain/serviceVersionChainName.js';
import type { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';
import type {
  IServiceOriginalCommandSubscriber,
  IServiceVersionRepo,
} from '../ServiceVersionRepo/types.js';

import type {
  IAggregateActorSessionAdmission,
  IServiceActorSessionAdmission,
} from './validateNativeActorSession.js';
import type {
  AggregateAdmissionInputSchema,
  ServiceAdmissionInputSchema,
} from './validateReleaseAdmission.js';

type IAddressed<NAME, METHOD> = NAME extends (key: infer K) => unknown
  ? METHOD extends (...args: infer A) => infer R
    ? (key: K, ...args: A) => R
    : never
  : never;

export interface IAggregateOperations {
  reconcileAggregateScheduleWake: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['reconcileScheduleWake']
  >;
  awaitAggregateStartup: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['awaitStartup']
  >;
  executeAggregateQuery: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['executeAggregateQuery']
  >;
  checkAggregateSessionAccess: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['checkSessionAccess']
  >;
  authorizeAggregateSession: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['authorizeAggregateSession']
  >;
  readAggregateEvaluatedCommand: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['readEvaluatedCommand']
  >;
  readAggregateStatelessActorSnapshot: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['readStatelessActorSnapshot']
  >;
  readAggregatePage: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['readPage']
  >;
  inspectAggregateInvocation: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['inspectInvocation']
  >;
  inspectPendingAggregateInvocations: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['inspectPendingInvocations']
  >;
  enqueueAggregateInvocation: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['enqueueInvocation']
  >;
  inspectAggregatePinnedReads: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['inspectPinnedReads']
  >;
  replayAggregateCommands: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['replayCommands']
  >;
  subscribeAggregateSelection: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['subscribeSelection']
  >;
  stopAggregateSelection: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['stopSelection']
  >;
  catchupAggregateSelection: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['catchupSelection']
  >;
  catchupAggregateCommands: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['catchupCommands']
  >;
  readAggregateApi: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['readReleaseApi']
  >;
  deliverAggregateCommands: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateOriginalCommandSubscriber['receive']
  >;
  getAggregateEvaluatedCommand: IAddressed<
    typeof aggregateVersionChainNameUtils.makeName,
    AggregateVersionChain['getEvaluatedCommand']
  >;
  getAggregateEvaluatedCommandPage: IAddressed<
    typeof aggregateVersionChainNameUtils.makeName,
    AggregateVersionChain['getEvaluatedCommandPage']
  >;
  retireAggregateAgentSubscription: IAddressed<
    typeof aggregateVersionChainNameUtils.makeName,
    AggregateVersionChain['retireAgentSubscription']
  >;
  enrollAggregateAgent: IAddressed<
    typeof aggregateVersionChainNameUtils.makeName,
    AggregateVersionChain['enrollAgentFromImportedCheckpoint']
  >;
  getAggregateActorInitializationStatus: IAddressed<
    typeof aggregateActorVersionRepoNameUtils.makeName,
    AggregateActorVersionRepo['getInitializationStatus']
  >;
  getAggregateActorSnapshot: IAddressed<
    typeof aggregateActorVersionRepoNameUtils.makeName,
    AggregateActorVersionRepo['getSnapshot']
  >;
  inspectAggregateActorPinnedReads: IAddressed<
    typeof aggregateActorVersionRepoNameUtils.makeName,
    AggregateActorVersionRepo['inspectPinnedReads']
  >;
  preflightAggregateVersionRepo: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['preflightStorage']
  >;
  preflightAggregateVersionChain: IAddressed<
    typeof aggregateVersionChainNameUtils.makeName,
    AggregateVersionChain['preflightStorage']
  >;
  preflightAggregateVersionArchive: IAddressed<
    typeof aggregateVersionArchiveNameUtils.makeName,
    AggregateVersionArchive['preflightStorage']
  >;
  preflightAggregateActorVersionRepo: IAddressed<
    typeof aggregateActorVersionRepoNameUtils.makeName,
    AggregateActorVersionRepo['preflightStorage']
  >;
  getAggregateVersionRepoTableRows: IAddressed<
    typeof aggregateVersionRepoNameUtils.makeName,
    IAggregateVersionRepo['getRepoTableRows']
  >;
  getAggregateVersionChainTableRows: IAddressed<
    typeof aggregateVersionChainNameUtils.makeName,
    AggregateVersionChain['getRepoTableRows']
  >;
  getAggregateVersionArchiveTableRows: IAddressed<
    typeof aggregateVersionArchiveNameUtils.makeName,
    AggregateVersionArchive['getRepoTableRows']
  >;
  wakeAggregateActorSchedules: IAddressed<
    typeof aggregateActorVersionRepoNameUtils.makeName,
    AggregateActorVersionRepo['wakeActorSchedules']
  >;
  getAggregateActorVersionRepoTableRows: IAddressed<
    typeof aggregateActorVersionRepoNameUtils.makeName,
    AggregateActorVersionRepo['getRepoTableRows']
  >;
}

export interface IServiceOperations {
  reconcileServiceScheduleWake: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['reconcileScheduleWake']
  >;
  awaitServiceStartup: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['awaitStartup']
  >;
  executeServiceQuery: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['executeServiceQuery']
  >;
  checkServiceSessionAccess: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['checkSessionAccess']
  >;
  authorizeServiceSession: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['authorizeServiceSession']
  >;
  readServiceEvaluatedCommand: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['readEvaluatedCommand']
  >;
  readServiceStatelessActorSnapshot: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['readStatelessActorSnapshot']
  >;
  readServicePage: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['readPage']
  >;
  inspectServiceInvocation: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['inspectInvocation']
  >;
  inspectPendingServiceInvocations: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['inspectPendingInvocations']
  >;
  enqueueServiceInvocation: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['enqueueInvocation']
  >;
  inspectServicePinnedReads: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['inspectPinnedReads']
  >;
  replayServiceCommands: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['replayCommands']
  >;
  subscribeServiceSelection: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['subscribeSelection']
  >;
  stopServiceSelection: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['stopSelection']
  >;
  catchupServiceSelection: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['catchupSelection']
  >;
  catchupServiceCommands: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['catchupCommands']
  >;
  readServiceApi: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['readReleaseApi']
  >;
  readServiceActorResource: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['readActorResource']
  >;
  getServiceEvaluatedCommand: IAddressed<
    typeof serviceVersionChainNameUtils.makeName,
    ServiceVersionChain['getEvaluatedCommand']
  >;
  getServiceEvaluatedCommandPage: IAddressed<
    typeof serviceVersionChainNameUtils.makeName,
    ServiceVersionChain['getEvaluatedCommandPage']
  >;
  retireServiceAgentSubscription: IAddressed<
    typeof serviceVersionChainNameUtils.makeName,
    ServiceVersionChain['retireAgentSubscription']
  >;
  enrollServiceAgent: IAddressed<
    typeof serviceVersionChainNameUtils.makeName,
    ServiceVersionChain['enrollAgentFromImportedCheckpoint']
  >;
  getServiceActorInitializationStatus: IAddressed<
    typeof serviceActorVersionRepoNameUtils.makeName,
    ServiceActorVersionRepo['getInitializationStatus']
  >;
  getServiceActorSnapshot: IAddressed<
    typeof serviceActorVersionRepoNameUtils.makeName,
    ServiceActorVersionRepo['getSnapshot']
  >;
  inspectServiceActorPinnedReads: IAddressed<
    typeof serviceActorVersionRepoNameUtils.makeName,
    ServiceActorVersionRepo['inspectPinnedReads']
  >;
  preflightServiceVersionRepo: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['preflightStorage']
  >;
  preflightServiceVersionChain: IAddressed<
    typeof serviceVersionChainNameUtils.makeName,
    ServiceVersionChain['preflightStorage']
  >;
  preflightServiceVersionArchive: IAddressed<
    typeof serviceVersionArchiveNameUtils.makeName,
    ServiceVersionArchive['preflightStorage']
  >;
  preflightServiceActorVersionRepo: IAddressed<
    typeof serviceActorVersionRepoNameUtils.makeName,
    ServiceActorVersionRepo['preflightStorage']
  >;
  getServiceVersionRepoTableRows: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceVersionRepo['getRepoTableRows']
  >;
  getServiceVersionChainTableRows: IAddressed<
    typeof serviceVersionChainNameUtils.makeName,
    ServiceVersionChain['getRepoTableRows']
  >;
  getServiceVersionArchiveTableRows: IAddressed<
    typeof serviceVersionArchiveNameUtils.makeName,
    ServiceVersionArchive['getRepoTableRows']
  >;
  wakeServiceActorSchedules: IAddressed<
    typeof serviceActorVersionRepoNameUtils.makeName,
    ServiceActorVersionRepo['wakeActorSchedules']
  >;
  getServiceActorVersionRepoTableRows: IAddressed<
    typeof serviceActorVersionRepoNameUtils.makeName,
    ServiceActorVersionRepo['getRepoTableRows']
  >;
}

export interface IOwnerReleaseWorkerBinding
  extends IAggregateOperations, IServiceOperations {
  fetch(request: Request): Promise<Response>;
  authenticateAggregateActor(
    systemId: string,
    props: Parameters<typeof authenticateAggregate>[0],
  ): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<typeof authenticateAggregate>>,
      IZerospinErrorJson
    >
  >;
  authenticateServiceActor(
    systemId: string,
    props: Parameters<typeof admitService>[0],
  ): Promise<
    IRpcEnvelope<
      Effect.Success<ReturnType<typeof admitService>>,
      IZerospinErrorJson
    >
  >;
  validateAggregateActorSession(
    systemId: string,
    admission: IAggregateActorSessionAdmission,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  validateServiceActorSession(
    systemId: string,
    admission: IServiceActorSessionAdmission,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  validateAggregateAdmission(
    systemId: string,
    command: typeof AggregateAdmissionInputSchema.Type,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  validateServiceAdmission(
    systemId: string,
    command: typeof ServiceAdmissionInputSchema.Type,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
}

// Only the original-command outbox receives this extra operation.
export interface IOriginalDeliveryWorker {
  deliverServiceCommands: IAddressed<
    typeof serviceVersionRepoNameUtils.makeName,
    IServiceOriginalCommandSubscriber['receive']
  >;
}

declare global {
  namespace Cloudflare {
    interface Env {
      ZEROSPIN_HOSTED_SERVICE_DISPATCH?: IServiceOperations &
        Pick<IOwnerReleaseWorkerBinding, 'validateServiceAdmission' | 'fetch'>;
      [name: `ZEROSPIN_RELEASE_${string}`]:
        | IOwnerReleaseWorkerBinding
        | undefined;
    }
  }
}
