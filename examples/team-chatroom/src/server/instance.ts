import * as Schema from 'effect/Schema';

export const instanceSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    ZEROSPIN_API_URL: Schema.NonEmptyString,
    ZEROSPIN_SECRET_KEY: Schema.NonEmptyString,
  }),
);
