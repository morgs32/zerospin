import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IAggregateSessionSnapshot } from '@zerospin/core/aggregateSession/types';
import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import type { IEvaluatedAggregateCommand } from '@zerospin/core/contracts/evaluatedAggregateCommand';
import type { IIdentityBindings } from '@zerospin/core/identity/IdentityBindingsSchema';
import type {
  IReadQuery,
  IReadQueryResult,
} from '@zerospin/core/models/reads/ReadQuerySchema';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IReleaseApiMethods } from '@zerospin/core/systemApi/IReleaseApiRpc';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import type { RpcTarget } from 'cloudflare:workers';

import type { IAggregateActorVersionKey } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import type { IAdmittedAggregateCommand } from '../AggregateChain/types.js';
import type { IAggregateActorProjectionSnapshotRequest } from '../aggregateProjection/types.js';
import type {
  AggregateExternalContinuationSchema,
  AggregateInvocation,
  IEnqueueAcknowledgement,
  IInvocationInspection,
} from '../externalOperations/invocationStorage.js';
import type { IFanoutDelivery } from '../makeFanoutQueue/makeFanoutQueue.js';
import type { IAggregateSelectionSubscription } from '../makeSelectionFanoutQueue/selectionEnrollment.js';
import type { ISelectionStop } from '../makeSelectionFanoutQueue/selectionStorage.js';
import type {
  IBranchScheduleRead,
  IResourceBranchCursor,
  IResourceBranchPage,
} from '../resourceBranch/resourceBranch.js';
import type { IChainWorkStep } from '../SystemRepo/releaseUse/makeChainReleaseWork.js';
import type { IPinnedReadCount } from '../SystemRepo/releaseUse/releaseUse.js';

export type IAggregateOriginalCommandSubscriber = RpcTarget & {
  receive(
    commands: readonly IAdmittedAggregateCommand[],
  ): Promise<
    IRpcEnvelope<readonly IEvaluatedAggregateCommand[], IZerospinErrorJson>
  >;
};

/** Native RPC surface of the Aggregate release's materialization. */
export interface IAggregateVersionRepo {
  activateScheduling(
    actorKeys: readonly IAggregateActorVersionKey[],
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  inspectPendingInvocations(): Promise<
    IRpcEnvelope<readonly IChainWorkStep[], IZerospinErrorJson>
  >;
  inspectInvocation(
    position: IExternalOperationPosition,
  ): Promise<
    IRpcEnvelope<
      IInvocationInspection<typeof AggregateExternalContinuationSchema.Type>,
      IZerospinErrorJson
    >
  >;
  enqueueInvocation(
    input: typeof AggregateInvocation.Type,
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
    method: string,
    input: unknown,
    freshness?: 'finalized',
  ): ReturnType<IReleaseApiMethods[string]>;
  replayCommands(
    delivery: IFanoutDelivery<IAdmittedAggregateCommand>,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  subscribeSelection(
    props: IAggregateSelectionSubscription,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  stopSelection(
    props: ISelectionStop,
  ): Promise<IRpcEnvelope<boolean, IZerospinErrorJson>>;
  catchupSelection(
    props: IAggregateSelectionSubscription,
    callerLifetime?: ReadableStream<Uint8Array>,
  ): Promise<IRpcEnvelope<number, IZerospinErrorJson>>;
  catchupCommands(
    index?: number,
  ): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;

  readStatelessActorSnapshot(
    actor: Pick<
      IAggregateActorVersionKey,
      'actorName' | 'actorVersion' | 'identity'
    >,
    request: Omit<IAggregateActorProjectionSnapshotRequest, 'nodeId'>,
  ): Promise<IRpcEnvelope<IAggregateSessionSnapshot, IZerospinErrorJson>>;
  readPage(
    cursor: IResourceBranchCursor | null,
    minimumAggregateIndex?: number,
    schedule?: IBranchScheduleRead,
  ): Promise<IRpcEnvelope<IResourceBranchPage, IZerospinErrorJson>>;
  deliverCommands: IAggregateOriginalCommandSubscriber['receive'];
  readonly finalizeCommandSubscriber: IAggregateOriginalCommandSubscriber;
  replayCommandsFanoutSubscriber(sourceKey: {
    systemId: string;
    aggregateId: string;
    aggregateName: string;
  }): RpcTarget & {
    receive(
      delivery: IFanoutDelivery<IAdmittedAggregateCommand>,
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
    origin: 'direct' | 'session';
    claims: Readonly<Record<string, unknown>>;
  }): Promise<IRpcEnvelope<number | null, IZerospinErrorJson>>;
  authorizeAggregateSession(props: {
    sessionName: string;
    claims: Readonly<Record<string, unknown>>;
    aggregateSessionLock: IAggregateSessionLock;
  }): Promise<
    IRpcEnvelope<
      {
        aggregateSessionLock: IAggregateSessionLock;
        identityBindings: IIdentityBindings;
        initializedThrough?: number;
      },
      IZerospinErrorJson
    >
  >;
  readEvaluatedCommand(props: {
    aggregateIndex: number;
    command?: IAdmittedAggregateCommand;
  }): Promise<IRpcEnvelope<IEvaluatedAggregateCommand, IZerospinErrorJson>>;
  executeAggregateQuery(
    query: IReadQuery,
  ): Promise<IRpcEnvelope<IReadQueryResult, IZerospinErrorJson>>;
}
