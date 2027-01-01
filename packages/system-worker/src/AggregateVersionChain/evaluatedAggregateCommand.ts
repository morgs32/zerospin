import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { EncodedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import {
  EvaluatedAggregateCommandSchema,
  EvaluatedAggregateOperationSchema,
  type IEvaluatedAggregateCommand,
} from '@zerospin/core/contracts/evaluatedAggregateCommand';
import { AdmittedAggregateSubscriptionCommandSchema } from '@zerospin/core/contracts/subscriptionCommand';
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

const isActorIdentity = Schema.is(
  Schema.JsonObject.check(Schema.isMinProperties(1)),
);

export function hasInvalidActorIdentity(command: IEvaluatedAggregateCommand) {
  return 'claims' in command && !isActorIdentity(command.claims.identity);
}

/** A replay belongs to the release's history. Only the original resolves a Node push. */
export function originalSessionPush(
  command: IEvaluatedAggregateCommand,
  aggregateVersion: number,
) {
  return command.origin === 'session' &&
    command.aggregateVersion === aggregateVersion
    ? command
    : null;
}

/** Each delivery retains the complete evaluated command until acknowledged. */
export const evaluatedAggregateCommandShape = {
  aggregateIndex: primitives.integer({ primaryKey: true }),
  id: primitives.text(),
  ...commandProvenanceShape,
  commandName: primitives.text(),
  payload: primitives.text(),
  contractVersion: primitives.integer(),
  aggregateId: primitives.text(),
  aggregateName: primitives.text(),
  aggregateVersion: primitives.integer({ nullable: true }),
  ...commandOutcomeShape,
  dispositionChainHash: primitives.text(),
  operations: primitives.json({
    schema: Schema.Array(EvaluatedAggregateOperationSchema),
  }),
};

/** Encode the complete admitted input with its release-local evaluation. */
export function encodeAggregateEvaluatedCommandRow(
  command: IEvaluatedAggregateCommand,
) {
  const { outcome, ...admitted } = command;
  return {
    ...admitted,
    ...encodeCommandOutcomeColumns(outcome),
    ...encodeCommandProvenance(command),
    actorAccess:
      command.origin === 'subscription' ? null : (command.actorAccess ?? null),
    aggregateVersion:
      command.origin === 'subscription' ? null : command.aggregateVersion,
    payload:
      command.origin === 'subscription'
        ? JSON.stringify(command.payload)
        : command.payload,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeAggregateCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return Schema.decodeUnknownEffect(
    Schema.toType(EncodedAggregateCommandSchema),
  )(commandInput(row), { onExcessProperty: 'error' });
}

/** Decode relational provenance before restoring the complete immutable evaluation. */
export function decodeAggregateEvaluatedCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  if (row.origin === 'subscription') {
    return Schema.decodeUnknownEffect(
      AdmittedAggregateSubscriptionCommandSchema,
    )(subscriptionInput(row), { onExcessProperty: 'error' }).pipe(
      Effect.flatMap(command =>
        Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
          command,
          outcome,
        })),
      ),
      Effect.flatMap(({ command, outcome }) =>
        Schema.decodeUnknownEffect(
          Schema.toType(EvaluatedAggregateCommandSchema),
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
  return decodeAggregateCommandRow(row).pipe(
    Effect.flatMap(command =>
      Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
        command,
        outcome,
      })),
    ),
    Effect.flatMap(({ command, outcome }) =>
      Schema.decodeUnknownEffect(
        Schema.toType(EvaluatedAggregateCommandSchema),
      )({
        ...command,
        aggregateIndex: row.aggregateIndex,
        ...(row.actorAccess === null ? {} : { actorAccess: row.actorAccess }),
        outcome,
        dispositionChainHash: row.dispositionChainHash,
        operations: row.operations,
      }),
    ),
  );
}

export {
  EvaluatedAggregateCommandSchema,
  EvaluatedAggregateOperationSchema,
  type IEvaluatedAggregateCommand,
  type IEvaluatedAggregateOperation,
} from '@zerospin/core/contracts/evaluatedAggregateCommand';
