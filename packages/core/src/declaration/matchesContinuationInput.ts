import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { makeContinuationInput } from '../contracts/continuation.ts';
import type { IContractSpec } from '../contracts/types.ts';

const Document = Schema.Struct({
  dialect: Schema.Literal('draft-2020-12'),
  schema: Schema.JsonObject,
  definitions: Schema.JsonObject,
});

const Input = Schema.Struct({
  properties: Schema.Struct({
    payload: Schema.JsonObject,
    outcome: Schema.Struct({
      anyOf: Schema.NonEmptyArray(
        Schema.Struct({ properties: Schema.JsonObject }),
      ),
    }),
  }),
});

// Use the actual codec for the fixed outcome branches. Only the payload and
// success fields vary by source, and the success schema can reference definitions.
function inputTemplate(codec: ReturnType<typeof makeContinuationInput>) {
  const document = Schema.toJsonSchemaDocument(codec);
  if (!Schema.is(Input)(document.schema)) {
    throw new Error('Invalid continuation input projection');
  }
  return { ...document, schema: document.schema };
}

const external = inputTemplate(
  makeContinuationInput({ response: Schema.Unknown }, Schema.Unknown),
);
const command = inputTemplate(
  makeContinuationInput(
    { result: Schema.Unknown, failures: {} },
    Schema.Unknown,
  ),
);

/** Compare the complete frozen envelope, including the source result's referenced definitions. */
export function matchesContinuationInput(
  source: NonNullable<IContractSpec['continues']>,
  resultJsonSchema?: unknown,
) {
  const { payloadJsonSchema, inputJsonSchema } = source;
  if (
    !Schema.is(Document)(payloadJsonSchema) ||
    !Schema.is(Document)(inputJsonSchema) ||
    !Schema.is(Input)(inputJsonSchema.schema)
  ) {
    return false;
  }
  // A standalone ReleaseSpec can check the command envelope. Only SystemSpec
  // has the registered destination result to compare against that envelope.
  let result = resultJsonSchema;
  if (source.operationName === 'command' && result === undefined) {
    result = {
      ...inputJsonSchema,
      schema:
        inputJsonSchema.schema.properties.outcome.anyOf[0].properties.success,
    };
  } else if (source.operationName === 'command' && result === null) {
    result = Schema.toJsonSchemaDocument(Schema.Null);
  }
  if (!Schema.is(Document)(result)) return false;
  const expected = structuredClone(
    source.operationName === 'external' ? external : command,
  );
  const { properties } = expected.schema;
  Object.assign(properties, { payload: payloadJsonSchema.schema });
  Object.assign(properties.outcome.anyOf[0].properties, {
    success: result.schema,
  });
  return isEqual(inputJsonSchema, {
    ...expected,
    definitions: result.definitions,
  });
}
