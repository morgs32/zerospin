import * as Schema from 'effect/Schema';

// Effect's empty Struct accepts any non-null value, even under onExcessProperty: 'error'.
export const emptyObjectCheck = Schema.makeFilter(
  Schema.is(Schema.Record(Schema.String, Schema.Never)),
);
