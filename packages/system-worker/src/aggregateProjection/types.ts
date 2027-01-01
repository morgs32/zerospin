import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IErrorJson, IZerospinError } from '@zerospin/error';
import type { Effect } from 'effect';

import type { IEvaluatedAggregateCommand } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import type { IFanoutEnrollmentError } from '../makeFanoutQueue/makeFanoutQueue.js';
import type { IFanoutSubscriberCapability } from '../makeFanoutSubscriber/makeFanoutSubscriber.js';

import type { applyEvaluatedCommands } from './applyEvaluatedCommands/applyEvaluatedCommands.js';

export type IAggregateProjectionSubscriber = IFanoutSubscriberCapability<
  'actorVersionRepoFanout',
  IEvaluatedAggregateCommand,
  Effect.Error<ReturnType<typeof applyEvaluatedCommands>>,
  IZerospinError<'repo-key-encode-failed'>,
  IErrorJson<IZerospinError<'fanout-page-invalid'>>,
  IErrorJson<IFanoutEnrollmentError>
>;

/** Authenticated snapshot request against one exact Actor projection. */
export type IAggregateActorProjectionSnapshotRequest = {
  aggregateId: string;
  aggregateName: string;
  actorName: string;
  actorVersion: number;
  claims: Readonly<Record<string, unknown>>;
  sessionName: string;
  nodeId: string | null;
  initializedThrough?: number;
  aggregateSessionLock?: IAggregateSessionLock;
};
