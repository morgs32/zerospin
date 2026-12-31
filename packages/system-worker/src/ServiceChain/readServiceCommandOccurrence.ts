import { decodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { AdmittedServiceSubscriptionCommandSchema } from '@zerospin/core/contracts/subscriptionCommand';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { subscriptionInput } from '../commandProvenance.js';
import { decodeServiceCommandRow } from '../ServiceVersionChain/evaluatedServiceCommand.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

/** Decode retained facts and restore the owner from the bound Chain. */
export function readServiceCommandOccurrence(
  row: typeof serviceChainDbConfig.schema.commands.$inferSelect,
  key: { serviceName: string },
): IServiceCommandOccurrence {
  const decodedCommandRow = Schema.decodeUnknownSync(
    serviceChainDbConfig.tables.commands.codec,
  )(row);
  const outcome = decodeCommandOutcomeColumns(decodedCommandRow);
  if (decodedCommandRow.origin === 'subscription') {
    if (outcome !== null) {
      throw makeZerospinError('service-admitted-command-invalid');
    }
    return Schema.decodeUnknownSync(AdmittedServiceSubscriptionCommandSchema)(
      subscriptionInput({ ...decodedCommandRow, serviceName: key.serviceName }),
      { onExcessProperty: 'error' },
    );
  }
  const command = Effect.runSync(
    decodeServiceCommandRow({
      ...decodedCommandRow,
      serviceName: key.serviceName,
    }),
  );
  return {
    ...command,
    serviceIndex: decodedCommandRow.serviceIndex,
    ...(decodedCommandRow.actorAccess === null
      ? {}
      : { actorAccess: decodedCommandRow.actorAccess }),
    outcome,
  };
}
