import * as Schema from 'effect/Schema';

// A continuation of the exact open, kept out of command and storage identity.
export const SessionOpenProofSchema = Schema.Struct({
  expiresAt: Schema.NullOr(Schema.Finite),
  signature: Schema.NonEmptyString,
});
export type ISessionOpenProof = typeof SessionOpenProofSchema.Type;
