export {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
export {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
export { makeActor } from '@zerospin/core/actor/makeActor';
export { upgradeActor } from '@zerospin/core/actor/upgradeActor';
export { makeContract } from '@zerospin/core/contracts/make/makeContract';
export { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
export { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
export { makeLimitedModel } from '@zerospin/core/models/make/makeLimitedModel';
export { makeModel, upgradeModel } from '@zerospin/core/models/make/makeModel';
export type { IAgentRelease } from '@zerospin/core/agent/AgentReleaseSchema';

export { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';
export { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';
export type {
  IAggregateAgentRelease,
  IServiceAgentRelease,
} from '@zerospin/core/agent/types';
export { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';

export { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
export { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
export { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
export { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';

export type { IAggregateActorRelease } from '@zerospin/core/aggregateActor/make/constructAggregateActorRelease/constructAggregateActorRelease';
export type {
  IAggregateActorAuthorization,
  IAggregateActorSessionAccess,
  IAggregateQuerySelections,
  IAnyAggregateActorRelease,
} from '@zerospin/core/aggregateActor/types';

export { validateAggregateSessionCommand } from '@zerospin/core/aggregateSession/validateAggregateSessionCommand';
export { validateServiceSessionCommand } from '@zerospin/core/serviceSession/validateServiceSessionCommand';
export { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
export { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
export { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
export {
  resolveFailure,
  resolveSessionFailure,
} from '@zerospin/core/contracts/failureCodec';

export type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
export type {
  IExternalOutcome,
  IExternalRequestFailure,
} from '@zerospin/core/contracts/ExternalOutcomeSchema';
export type {
  IAggregateCommand,
  ICommand,
  IServiceCommand,
  IInferFailure,
} from '@zerospin/core/contracts/types';
export {
  aggregateActorClaimsSchema,
  serviceActorClaimsSchema,
} from '@zerospin/core/identity/actorClaimsSchema';
export { makeIdentity } from '@zerospin/core/identity/makeIdentity';
export type { IDb, IResourceDbConfig } from '@zerospin/core/drizzle/types';
export { makeGuard } from '@zerospin/core/guards/make/makeGuard';
export { defineModel } from '@zerospin/core/models/defineModel';
export { modelId } from '@zerospin/core/models/modelId';
export { modelRef } from '@zerospin/core/models/modelRef';
export { makeId } from '@zerospin/core/models/make/makeId';
export { makeIdSchema } from '@zerospin/core/models/make/makeIdSchema';

export { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
export { prefixId } from '@zerospin/core/models/prefixId';
export type {
  IAggregateId,
  IInferCommandPayload,
  IInferPayloadInput,
  IInferResource,
} from '@zerospin/core/models/types';
export { defineService } from '@zerospin/core/service/defineService';

export { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

export type { IServiceActorRelease } from '@zerospin/core/serviceActor/make/constructServiceActorRelease';
export type {
  IAnyServiceActorRelease,
  IServiceActorAuthorization,
  IServiceQuerySelections,
} from '@zerospin/core/serviceActor/types';

export { PublishableKey } from '@zerospin/core/services/PublishableKey';
export { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
export { ZerospinSuccess } from '@zerospin/core/success/ZerospinSuccess';
export { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
export { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
export { makeConfig } from '@zerospin/core/system/make/makeConfig';
export type {
  ISystemConfig,
  ISystemId,
  ISystemSpec,
} from '@zerospin/core/system/types';
export { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
export {
  ActorError,
  AggregateError,
  ContractError,
  ZerospinError,
  encodeError,
  ensureZerospinError,
  getBackendTrace,
  isZerospinError,
  makeZerospinError,
  matchZerospinErrorCode,
  prettyUnknownFailure,
  type IErrorJson,
  type IAnyError,
  type IBackendTrace,
  type IRecognizedFailure,
  type IResult,
  type IZerospinError,
  type IZerospinErrorJson,
} from '@zerospin/error';
export { CuidFactory, primitives } from '@zerospin/shapes';
export { ZEROSPIN_SDK_VERSION } from './version.js';

export { resolveContractResult } from '@zerospin/core/contracts/resultCodec';
export type {
  IAggregateSessionSubmission,
  IInferContractOperations,
  IInferContractResult,
} from '@zerospin/core/contracts/types';

export type { IBrowserCommand } from '@zerospin/core/contracts/BrowserCommandSchema';

export { RowNotFound } from '@zerospin/core/contracts/RowNotFound';
export { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';

export type { ISystemApi } from '@zerospin/core/systemApi/ISystemApi';
export type { ISeedProgram } from '@zerospin/core/systemApi/ISeedProgram';

export { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
export { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
export type { IAggregateDefinition } from '@zerospin/core/aggregate/defineAggregate';
export type { IServiceDefinition } from '@zerospin/core/service/defineService';
export type { IAggregateExternalContractDefinition } from '@zerospin/core/contracts/defineAggregateExternalContract';
export type { IServiceExternalContractDefinition } from '@zerospin/core/contracts/defineServiceExternalContract';
