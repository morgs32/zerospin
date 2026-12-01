import * as Schema from 'effect/Schema';

export const instanceSettings = Schema.decodeUnknownSync(
  Schema.Struct({
    ZEROSPIN_SYSTEM_URL: Schema.NonEmptyString,
    ZEROSPIN_SECRET_KEY: Schema.NonEmptyString,
  }),
);
