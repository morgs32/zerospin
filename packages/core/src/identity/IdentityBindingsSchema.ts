import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

export const IdentityBindingsSchema = Schema.Record(
  Schema.NonEmptyString,
  Schema.Struct({
    contractVersion: VersionSchema,
    identityBindings: Schema.Record(
      Schema.NonEmptyString,
      Schema.NonEmptyString,
    ),
  }),
);
export type IIdentityBindings = typeof IdentityBindingsSchema.Type;
