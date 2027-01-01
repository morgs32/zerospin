import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import {
  EvaluatedServiceCommandSchema,
  EvaluatedServiceOperationSchema,
  type IEvaluatedServiceCommand,
} from '@zerospin/core/contracts/evaluatedServiceCommand';
import { AdmittedServiceSubscriptionCommandSchema } from '@zerospin/core/contracts/subscriptionCommand';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  commandOutcomeShape,
  decodeFinalCommandOutcomeRow,
} from '../commandOutcomeStorage.js';
import {
  commandInput,
  commandProvenanceShape,
  encodeCommandProvenance,
  subscriptionInput,
} from '../commandProvenance.js';

/** Each delivery retains the complete evaluated command until acknowledged. */
export const evaluatedServiceCommandShape = {
  serviceIndex: primitives.integer({ primaryKey: true }),
  id: primitives.text(),
  ...commandProvenanceShape,
  commandName: primitives.text(),
  payload: primitives.text(),
  contractVersion: primitives.integer(),
  serviceName: primitives.text(),
  serviceVersion: primitives.integer({ nullable: true }),
  ...commandOutcomeShape,
  dispositionChainHash: primitives.text(),
  operations: primitives.json({
    schema: Schema.Array(EvaluatedServiceOperationSchema),
  }),
};

export type IServiceCommandCheckpoint = {
  serviceIndex: number;
  id: string | null;
  dispositionChainHash: string;
};

/** Encode the complete admitted input with its release-local evaluation. */
export function encodeServiceEvaluatedCommandRow(
  command: IEvaluatedServiceCommand,
) {
  const { outcome, ...admitted } = command;
  return {
    ...admitted,
    ...encodeCommandOutcomeColumns(outcome),
    ...encodeCommandProvenance(command),
    actorAccess:
      command.origin === 'subscription' ? null : (command.actorAccess ?? null),
    serviceVersion:
      command.origin === 'subscription' ? null : command.serviceVersion,
    payload:
      command.origin === 'subscription'
        ? JSON.stringify(command.payload)
        : command.payload,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeServiceCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return Schema.decodeUnknownEffect(Schema.toType(EncodedServiceCommandSchema))(
    commandInput(row),
    { onExcessProperty: 'error' },
  );
}

/** Decode relational provenance before restoring the complete immutable evaluation. */
export function decodeServiceEvaluatedCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  if (row.origin === 'subscription') {
    return Schema.decodeUnknownEffect(AdmittedServiceSubscriptionCommandSchema)(
      subscriptionInput(row),
      { onExcessProperty: 'error' },
    ).pipe(
      Effect.flatMap(command =>
        Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
          command,
          outcome,
        })),
      ),
      Effect.flatMap(({ command, outcome }) =>
        Schema.decodeUnknownEffect(
          Schema.toType(EvaluatedServiceCommandSchema),
        )(
          {
            ...command,
            outcome,
            dispositionChainHash: row.dispositionChainHash,
            operations: row.operations,
          },
          { onExcessProperty: 'error' },
        ),
      ),
    );
  }
  return decodeServiceCommandRow(row).pipe(
    Effect.flatMap(command =>
      Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
        command,
        outcome,
      })),
    ),
    Effect.flatMap(({ command, outcome }) =>
      Schema.decodeUnknownEffect(Schema.toType(EvaluatedServiceCommandSchema))({
        ...command,
        serviceIndex: row.serviceIndex,
        ...(row.actorAccess === null ? {} : { actorAccess: row.actorAccess }),
        outcome,
        dispositionChainHash: row.dispositionChainHash,
        operations: row.operations,
      }),
    ),
  );
}

export {
  EvaluatedServiceCommandSchema,
  EvaluatedServiceOperationSchema,
  type IEvaluatedServiceCommand,
  type IEvaluatedServiceOperation,
} from '@zerospin/core/contracts/evaluatedServiceCommand';
