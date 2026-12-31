import { decodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { AdmittedAggregateSubscriptionCommandSchema } from '@zerospin/core/contracts/subscriptionCommand';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { decodeAggregateCommandRow } from '../AggregateVersionChain/evaluatedAggregateCommand.js';
import { subscriptionInput } from '../commandProvenance.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import type { IAdmittedAggregateCommand } from './types.js';

/** Decode retained facts and restore the owner from the bound Chain. */
export function readAdmittedAggregateCommand(
  row: typeof aggregateChainDbConfig.schema.commands.$inferSelect,
  key: { aggregateId: string; aggregateName: string },
): IAdmittedAggregateCommand {
  const decodedCommandRow = Schema.decodeUnknownSync(
    aggregateChainDbConfig.tables.commands.codec,
  )(row);
  const outcome = decodeCommandOutcomeColumns(decodedCommandRow);
  if (decodedCommandRow.origin === 'subscription') {
    if (outcome !== null) {
      throw makeZerospinError('aggregate-admitted-command-invalid');
    }
    return Schema.decodeUnknownSync(AdmittedAggregateSubscriptionCommandSchema)(
      subscriptionInput({
        ...decodedCommandRow,
        aggregateName: key.aggregateName,
        aggregateId: key.aggregateId,
      }),
      { onExcessProperty: 'error' },
    );
  }
  const command = Effect.runSync(
    decodeAggregateCommandRow({
      ...decodedCommandRow,
      aggregateId: key.aggregateId,
      aggregateName: key.aggregateName,
    }),
  );
  return {
    ...command,
    aggregateIndex: decodedCommandRow.aggregateIndex,
    ...(decodedCommandRow.actorAccess === null
      ? {}
      : { actorAccess: decodedCommandRow.actorAccess }),
    outcome,
  };
}
