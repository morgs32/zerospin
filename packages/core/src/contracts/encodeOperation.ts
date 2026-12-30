import { mapParseError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

import {
  boundOperationCodecs,
  OperationIndexSchema,
} from './operationCodecs.ts';
import type { IAppliedOperation, IEncodedOperation } from './types.ts';

export const EncodedOperationSchema = Schema.Struct({
  commandId: Schema.String,
  operationIndex: OperationIndexSchema,
  modelName: Schema.String,
  modelVersion: VersionSchema,
  resourceId: Schema.String,
  operationName: Schema.Literals(['create', 'delete', 'move', 'update']),
  body: Schema.String,
}) satisfies Schema.Codec<IEncodedOperation, unknown>;

/** Encode the complete forward operation through its canonical model leaf. */
export const encodeOperation = Effect.fn('encodeOperation')(function* (props: {
  commandId: string;
  operationIndex: number;
  operation: IAppliedOperation;
}) {
  const { operation, commandId, operationIndex } = props;
  const codecs = boundOperationCodecs(operation).operations;
  yield* Schema.decodeUnknownEffect(
    Schema.toType(
      Schema.Union([codecs.create, codecs.update, codecs.delete, codecs.move]),
    ),
  )(
    {
      model: operation.model,
      modelVersion: operation.modelVersion,
      operationName: operation.operationName,
      resourceId: operation.resourceId,
      body: operation.body,
    },
    { onExcessProperty: 'error' },
  ).pipe(
    Effect.updateContext<never, never>(() => Context.empty()),
    mapParseError({
      code: 'invalid-operation-body',
      prefix: `Invalid operation for "${operation.model.modelName}"`,
    }),
  );
  return yield* Schema.decodeUnknownEffect(EncodedOperationSchema)({
    commandId,
    operationIndex,
    modelName: operation.model.modelName,
    modelVersion: operation.modelVersion,
    resourceId: operation.resourceId,
    operationName: operation.operationName,
    // JSON columns are already checked SQL strings. Only Dates still need portable conversion.
    body: JSON.stringify(
      operation.encodedAttributes === null
        ? operation.body
        : { ...operation.body, attributes: operation.encodedAttributes },
    ),
  }).pipe(
    mapParseError({
      code: 'invalid-operation-envelope',
      prefix: 'Invalid operation envelope',
    }),
  );
});
