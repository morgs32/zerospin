import { PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { mapValues } from 'es-toolkit';

import type { IModel } from './types.ts';

// Keep a portable field beside its decoded value at the receiving boundary.
// Both come from the same parse, so even a stateful decoder runs only once.
export function storedFields<A, E>(codec: Schema.Codec<A, E>) {
  const encoded = Schema.toEncoded(codec);
  return encoded.pipe(
    Schema.decodeTo(
      Schema.Struct({ encoded, decoded: codec }),
      SchemaTransformation.transform({
        decode: value => ({ encoded: value, decoded: value }),
        encode: fields => fields.encoded,
      }),
    ),
  );
}

/** SQLite needs decoded Dates and the original JSON strings. */
export function restoreEncodedFields(
  model: IModel,
  fields: {
    decoded: Readonly<Record<string, unknown>>;
    encoded: Readonly<Record<string, unknown>>;
  },
) {
  return mapValues(fields.decoded, (value, key) =>
    model.attributes[key]?.kind === PrimitiveKind.Json
      ? fields.encoded[key]
      : value,
  );
}
