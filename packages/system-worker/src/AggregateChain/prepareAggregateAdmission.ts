import type {
  IAggregateCommand,
  ICommandAdmissionInput,
} from '@zerospin/core/contracts/types';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';

import { enrollPinnedAggregatePredecessors } from './enrollAggregateRelease.js';

/** Fix a new rebuild's watermark before its own command enters the admitted prefix. */
export const prepareAggregateAdmission = Effect.fn(
  'AggregateChain.prepareAggregateAdmission',
)(function* (
  tx: ITx,
  command: ICommandAdmissionInput<IAggregateCommand> & { hook?: string },
  registered: ISystemSpec | undefined,
) {
  if (!registered) {
    return yield* makeZerospinError('command-admission-contract-unavailable');
  }
  yield* checkAdmissionGrant({ command, systemSpec: registered });
  enrollPinnedAggregatePredecessors(
    tx,
    registered,
    command.aggregateName,
    command.aggregateVersion,
  );
});
