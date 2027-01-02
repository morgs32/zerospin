import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedServiceCommand } from '@zerospin/core/contracts/evaluatedServiceCommand';
import type {
  IReadQuery,
  IReadQueryResult,
} from '@zerospin/core/models/reads/ReadQuerySchema';
import type { IEncodedResourceShape } from '@zerospin/core/models/types';
import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import type { IServiceSessionSnapshot } from '@zerospin/core/serviceSession/types';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IReleaseApiMethods } from '@zerospin/core/systemApi/IReleaseApiRpc';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import type { RpcTarget } from 'cloudflare:workers';

import type { IExternalInvocationRead } from '../externalOperations/externalInvocationRead.js';
import type {
  IEnqueueAcknowledgement,
  IInvocationInspection,
  ServiceExternalContinuationSchema,
  ServiceInvocation,
} from '../externalOperations/invocationStorage.js';
import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';
import type { IServiceSelectionSubscription } from '../makeSelectionFanoutQueue/selectionEnrollment.js';
import type { ISelectionStop } from '../makeSelectionFanoutQueue/selectionStorage.js';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import type { IServiceActorVersionKey } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import type { IServiceCommandOccurrence } from '../ServiceChain/types.js';
import type { IServiceSnapshotRequest } from '../serviceProjection/captureServiceSnapshot.js';
import type { IChainWorkStep } from '../SystemRepo/releaseUse/makeChainReleaseWork.js';
import type { IPinnedReadCount } from '../SystemRepo/releaseUse/releaseUse.js';

/**
 * The owning ServiceChain's outbox is the sole sender. After a lost
 * acknowledgement it resends the same admitted command and receives the saved
 * evaluated command for that serviceIndex.
 */
export type IServiceOriginalCommandSubscriber = RpcTarget & {
  receive(
    commands: readonly IServiceCommandOccurrence[],
  ): Promise<
    IRpcEnvelope<readonly IEvaluatedServiceCommand[], IZerospinErrorJson>
  >;
};

export interface IServiceOriginalCommandReceiver {
  deliverCommands: IServiceOriginalCommandSubscriber['receive'];
  readonly executeCommandSubscriber: IServiceOriginalCommandSubscriber;
}

/** Shared native RPC surface of the Service release's materialization. */
export interface IServiceVersionRepo {
  activateScheduling(
    actorKeys: readonly IServiceActorVersionKey[],
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  inspectPendingInvocations(): Promise<
    IRpcEnvelope<readonly IChainWorkStep[], IZerospinErrorJson>
  >;
  inspectInvocation(
    position: IExternalOperationPosition,
  ): Promise<
    IRpcEnvelope<
      IInvocationInspection<typeof ServiceExternalContinuationSchema.Type>,
      IZerospinErrorJson
    >
  >;
  enqueueInvocation(
    input: typeof ServiceInvocation.Type,
  ): Promise<IRpcEnvelope<IEnqueueAcknowledgement, IZerospinErrorJson>>;
  inspectPinnedReads(
    registrationId: string,
  ): Promise<
    IRpcEnvelope<
      { durableObjectId: string; reads: readonly IPinnedReadCount[] },
      never
    >
  >;

  readReleaseApi(
    method: string | IExternalInvocationRead,
    input: unknown,
  ): ReturnType<IReleaseApiMethods[string]>;
  replayCommands(
    delivery: IFanoutDelivery<IServiceCommandOccurrence>,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  subscribeSelection(
    props: IServiceSelectionSubscription,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  stopSelection(
    props: ISelectionStop,
  ): Promise<IRpcEnvelope<boolean, IZerospinErrorJson>>;
  catchupSelection(
    props: IServiceSelectionSubscription,
    callerLifetime?: ReadableStream<Uint8Array>,
  ): Promise<IRpcEnvelope<number, IZerospinErrorJson>>;
  catchupCommands(
    index?: number,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;

  readActorResource(props: {
    actorName: string;
    actorVersion: number;
    projection: Readonly<Record<string, string>>;
    modelName: string;
    id: string;
  }): Promise<IRpcEnvelope<IEncodedResourceShape | null, IZerospinErrorJson>>;
  readStatelessActorSnapshot(
    actor: Pick<
      IServiceActorVersionKey,
      'actorName' | 'actorVersion' | 'identity'
    >,
    request: Omit<IServiceSnapshotRequest, 'nodeId'>,
  ): Promise<IRpcEnvelope<IServiceSessionSnapshot, IZerospinErrorJson>>;
  readPage(
    cursor: IResourceBranchCursor | null,
    minimumServiceIndex?: number,
    schedule?: IBranchScheduleRead,
  ): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>>;
  replayCommandsFanoutSubscriber(sourceKey: {
    systemId: string;
    serviceName: string;
  }): RpcTarget & {
    receive(
      delivery: IFanoutDelivery<IServiceCommandOccurrence>,
    ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
    catchup(index?: number): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
    subscribe(index?: number): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  };
  preflightStorage(): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  awaitStartup(): Promise<IRpcEnvelope<void, never>>;
  getRepoTableRows(props: {
    tableName: string;
  }): Promise<IRpcEnvelope<IRepoTableData, IZerospinErrorJson>>;
  checkSessionAccess(props: {
    actorName: string;
    actorVersion: number;
    origin: 'direct' | 'session';
    claims: Readonly<Record<string, unknown>>;
  }): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  authorizeServiceSession(props: {
    serviceSessionLock: IServiceSessionLock;
    sessionName: string;
    claims: Readonly<Record<string, unknown>>;
  }): Promise<
    IRpcEnvelope<
      {
        serviceSessionLock: IServiceSessionLock;
        initializedThrough?: number;
      },
      IZerospinErrorJson
    >
  >;
  readEvaluatedCommand(props: {
    serviceIndex: number;
    command?: IServiceCommandOccurrence;
  }): Promise<IRpcEnvelope<IEvaluatedServiceCommand, IZerospinErrorJson>>;
  executeServiceQuery(
    query: IReadQuery,
  ): Promise<IRpcEnvelope<IReadQueryResult, IZerospinErrorJson>>;
}
