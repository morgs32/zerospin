import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

import {
  OperationDeclarationSchema,
  RecordedAggregateInputSchema,
  RecordedServiceInputSchema,
} from './CommandSchema.ts';

export const CommandOperationDeclarationSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  extension: Schema.optionalKey(Schema.Literal(true)),
});

const continuation = Schema.optionalKey(
  Schema.Struct({
    ownerVersion: VersionSchema,
    declaration: OperationDeclarationSchema,
  }),
);

/** Immutable ordinary System command inputs frozen by original source execution. */
export const RecordedCommandSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('aggregate'),
    command: RecordedAggregateInputSchema,
    continuation,
  }),
  Schema.Struct({
    type: Schema.Literal('service'),
    command: RecordedServiceInputSchema,
    continuation,
  }),
]);
export type IRecordedCommand = typeof RecordedCommandSchema.Type;
