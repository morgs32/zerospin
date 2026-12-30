import { PrimitiveKind, type IEncodedShape } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { operationPayloadSchema } from '../contracts/operationSchema.ts';

const RequiredFields = Schema.Struct({
  schema: Schema.Struct({ required: Schema.Array(Schema.String) }),
});

/** A complete operation payload includes defaulted fields and carries JSON as a string. */
export function matchesOperationPayload(
  shape: IEncodedShape,
  declared: unknown,
) {
  const payload = mapValues(shape, field => {
    if (field.kind === PrimitiveKind.Date) {
      return { kind: field.kind, nullable: field.nullable };
    }
    if (field.kind === PrimitiveKind.Json) {
      return { ...field, schema: Schema.Unknown };
    }
    return field;
  });
  const expected = Schema.toJsonSchemaDocument(operationPayloadSchema(payload));
  // JSON object order is immaterial. Effect emits the required names in field order.
  if (
    Schema.is(RequiredFields)(expected) &&
    Schema.is(RequiredFields)(declared)
  ) {
    if (
      !isEqual(
        expected.schema.required.toSorted(),
        declared.schema.required.toSorted(),
      )
    ) {
      return false;
    }
    Object.assign(expected.schema, { required: declared.schema.required });
  }
  return isEqual(expected, declared);
}
