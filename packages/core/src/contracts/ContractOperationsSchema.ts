import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

const jsonSchema = Schema.Unknown.check(
  Schema.makeFilter(Schema.is(Schema.Json)),
);

export const ContinuationReferenceSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  version: VersionSchema,
});

export type IContinuationReference = typeof ContinuationReferenceSchema.Type;

const CommandOperationSpecSchema = Schema.Struct({
  operationName: Schema.Literal('command'),
  family: Schema.Literals(['aggregate', 'service']),
  destinationName: Schema.NonEmptyString,
  destinationVersion: VersionSchema,
  contractName: Schema.NonEmptyString,
  contractVersion: VersionSchema,
  payloadJsonSchema: jsonSchema,
  continuation: Schema.optionalKey(ContinuationReferenceSchema),
});

/** The authored key identifies a send within its contract or extension. */
export const CommandOperationsSchema = Schema.Record(
  Schema.NonEmptyString,
  CommandOperationSpecSchema,
);

/** Local and external permissions are independent of their recording method names. */
export const ContractOperationsSchema = Schema.Array(
  Schema.Union([
    Schema.Struct({
      operationName: Schema.Literals(['create', 'update', 'delete', 'move']),
      model: Schema.Struct({
        modelName: Schema.NonEmptyString,
        version: VersionSchema,
      }),
    }),
    Schema.Struct({
      operationName: Schema.Literal('external'),
      family: Schema.Literals(['aggregate', 'service']),
      contractName: Schema.NonEmptyString,
      contractVersion: VersionSchema,
      payloadJsonSchema: jsonSchema,
    }),
  ]),
);
