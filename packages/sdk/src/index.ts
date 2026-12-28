export { makeContract } from '@zerospin/core/contracts/make/makeContract';
export { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
export { importAggregateSelection } from '@zerospin/core/models/importAggregateSelection';
export { importServiceSelection } from '@zerospin/core/models/importServiceSelection';
export { makeLimitedModel } from '@zerospin/core/models/make/makeLimitedModel';
export { makeModel, upgradeModel } from '@zerospin/core/models/make/makeModel';
export type { IAgentRelease } from '@zerospin/core/agent/AgentReleaseSchema';
export type {
  IAggregateAgentRelease,
  IServiceAgentRelease,
} from '@zerospin/core/agent/types';
export { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';

export type { IActorRelease } from '@zerospin/core/actor/types';
export type {
  IAggregateActorAuthorization,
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

export type {
  IAnyServiceActorRelease,
  IServiceActorAuthorization,
  IServiceQuerySelections,
} from '@zerospin/core/serviceActor/types';

export { PublishableKey } from '@zerospin/core/services/PublishableKey';
export { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
export { ZerospinSuccess } from '@zerospin/core/success/ZerospinSuccess';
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

export { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
export { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
export type { IAggregateDefinition } from '@zerospin/core/aggregate/defineAggregate';
export type { IServiceDefinition } from '@zerospin/core/service/defineService';
export type { IAggregateExternalContractDefinition } from '@zerospin/core/contracts/defineAggregateExternalContract';
export type { IServiceExternalContractDefinition } from '@zerospin/core/contracts/defineServiceExternalContract';

export { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
export type { IAggregateCommandSession } from '@zerospin/core/aggregateSession/types';
export { makeAggregateSessionModelId } from '@zerospin/core/aggregateSession/makeAggregateSessionModelId';
export { stageServiceSessionCommand } from '@zerospin/core/serviceSession/stageServiceSessionCommand';
export { makeServiceSessionModelId } from '@zerospin/core/serviceSession/makeServiceSessionModelId';
