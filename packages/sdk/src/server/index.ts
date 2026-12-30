export {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
export {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
export { makeActor } from '@zerospin/core/actor/makeActor';
export { Unrecorded } from '@zerospin/core/actor/Unrecorded';
export { upgradeActor } from '@zerospin/core/actor/upgradeActor';
export { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
export { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
export { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';
export { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';
export { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
export { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
export { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
export { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
export { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
export { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
export { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
export { makeConfig } from '@zerospin/core/system/make/makeConfig';

export { makeActorApi } from './makeActorApi.js';
export { makeSystemApi } from './makeSystemApi.js';
export type { ISeedProgram, ISystemApi } from './types.js';
