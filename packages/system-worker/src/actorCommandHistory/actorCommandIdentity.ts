import { canonicalSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';

const identity = Schema.Record(Schema.String, Schema.Unknown).check(
  Schema.makeFilter(Schema.is(Schema.JsonObject)),
);

// Session and direct commands route by the full verified identity, independently
// of field order, renewed claims, credential type and release.
export const actorCommandIdentity = Schema.String.pipe(
  Schema.decodeTo(
    Schema.fromJsonString(identity),
    SchemaTransformation.transform({
      decode: encoded => encoded,
      encode: encoded => canonicalSessionIdentity(JSON.parse(encoded)),
    }),
  ),
);
