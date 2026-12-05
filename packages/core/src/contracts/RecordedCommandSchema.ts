import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

import {
  DirectSystemAggregateCommandSchema,
  DirectSystemServiceCommandSchema,
} from './CommandSchema.ts';

export const CommandOperationDeclarationSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  extension: Schema.optionalKey(Schema.Literal(true)),
});

const continuation = Schema.optionalKey(
  Schema.Struct({
    ownerVersion: VersionSchema,
    declaration: CommandOperationDeclarationSchema.mapFields(fields => ({
      ...fields,
      operationKey: Schema.String,
    })),
  }),
);

/** Immutable ordinary System command inputs frozen by original source execution. */
export const RecordedCommandSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('aggregate'),
    command: DirectSystemAggregateCommandSchema,
    continuation,
  }),
  Schema.Struct({
    type: Schema.Literal('service'),
    command: DirectSystemServiceCommandSchema,
    continuation,
  }),
]);
export type IRecordedCommand = typeof RecordedCommandSchema.Type;
