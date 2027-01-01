import { isEqual } from 'es-toolkit';

import type { IAggregateSpec } from '../aggregate/AggregateSpecSchema.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IServiceSpec } from '../service/ServiceSpecSchema.ts';
import type { IAnyServiceRelease } from '../service/types.ts';
import { projectSortedRecord } from '../system/project/projectSortedRecord.ts';

import { makeContractSpec } from './makeContractSpec.ts';

function projectSubscriptionContracts(
  contracts:
    | IAnyAggregateRelease['subscriptions'][string]['contracts']
    | IAnyServiceRelease['subscriptions'][string]['contracts'],
) {
  return {
    startSubscription: makeContractSpec(contracts.startSubscription),
    applySubscriptionDelta: makeContractSpec(contracts.applySubscriptionDelta),
    endSubscription: makeContractSpec(contracts.endSubscription),
  };
}

export function projectAggregateSubscriptions(
  subscriptions: IAnyAggregateRelease['subscriptions'],
) {
  return projectSortedRecord(subscriptions, source => ({
    serviceName: source.service.name,
    serviceVersion: source.version,
    actorName: source.actor.name,
    actorVersion: source.actor.version,
    contracts: projectSubscriptionContracts(source.contracts),
  }));
}

export function projectServiceSubscriptions(
  subscriptions: IAnyServiceRelease['subscriptions'],
) {
  return projectSortedRecord(subscriptions, source => ({
    aggregateName: source.aggregate.name,
    aggregateVersion: source.version,
    actorName: source.actor.name,
    actorVersion: source.actor.version,
    contracts: projectSubscriptionContracts(source.contracts),
  }));
}

type ISubscriptionSpecs =
  | IAggregateSpec['subscriptions']
  | IServiceSpec['subscriptions'];

// A branch imports the predecessor's subscribed rows and evaluation checkpoint.
// The same table shape cannot make those rows valid for a different publisher pin.
export function sameBranchSubscriptions(
  subscriptions: ISubscriptionSpecs,
  predecessor: ISubscriptionSpecs,
) {
  return isEqual(subscriptions ?? {}, predecessor ?? {});
}
