import * as Schema from 'effect/Schema';

export const AdmissionRequestSchema = Schema.Struct({
  credentials: Schema.Unknown,
});
