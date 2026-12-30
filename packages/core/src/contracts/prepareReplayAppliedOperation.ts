import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';
import { restoreEncodedFields } from '../models/restoreEncodedFields.ts';
import {
  isSubscribed,
  resolveModels,
  type IModelDeclarations,
} from '../models/selectionModels.ts';
import type { IModel } from '../models/types.ts';

import { operationCodecs } from './operationCodecs.ts';
import type { IEncodedOperation, IOperation } from './types.ts';

type IReplayOperation = Pick<
  IEncodedOperation,
  'modelName' | 'modelVersion' | 'resourceId' | 'operationName' | 'body'
>;

const ReplayOperationSchema = Schema.Struct({
  modelName: Schema.String,
  modelVersion: VersionSchema,
  resourceId: Schema.String,
  operationName: Schema.Literals(['create', 'update', 'delete', 'move']),
  body: Schema.String,
});

/** The receiving owner already guarantees the exact model binding. */
export const prepareBoundReplayAppliedOperation = Effect.fn(
  'prepareBoundReplayAppliedOperation',
)(function* (props: {
  operation: IReplayOperation;
  model: IModel;
  preserveSourceTime: boolean;
}) {
  const { operation, model, preserveSourceTime } = props;
  const { stored, operations } = operationCodecs(model, preserveSourceTime);
  const decoded = yield* Schema.decodeUnknownEffect(
    Schema.Union([
      stored.create,
      stored.update,
      operations.delete,
      operations.move,
    ]),
  )(
    {
      modelName: operation.modelName,
      modelVersion: operation.modelVersion,
      resourceId: operation.resourceId,
      operationName: operation.operationName,
      body: operation.body,
    },
    { onExcessProperty: 'error' },
  ).pipe(
    Effect.updateContext<never, never>(() => Context.empty()),
    mapParseError({
      code: 'replay-current-applied-operation-invalid',
      prefix: 'Invalid complete replay operation',
    }),
  );
  if (
    decoded.operationName !== 'create' &&
    decoded.operationName !== 'update'
  ) {
    return decoded;
  }
  const { attributes } = decoded.body;
  const restored: IOperation<IModel, 'create' | 'update'> & {
    encodedAttributes: Readonly<Record<string, unknown>>;
  } = {
    model,
    modelVersion: decoded.modelVersion,
    operationName: decoded.operationName,
    resourceId: decoded.resourceId,
    body: { ...decoded.body, attributes: attributes.decoded },
    encodedAttributes: restoreEncodedFields(model, attributes),
  };
  return restored;
});

/** Resolve independently supplied replay identity once, then decode its bound body. */
export const prepareReplayAppliedOperation = Effect.fn(
  'prepareReplayAppliedOperation',
)(function* (props: {
  operation: IReplayOperation;
  controller: IModelDeclarations;
}) {
  const { controller, operation: inputOperation } = props;
  const operation = yield* Schema.decodeUnknownEffect(ReplayOperationSchema)(
    inputOperation,
    { onExcessProperty: 'error' },
  ).pipe(
    mapParseError({
      code: 'replay-operation-envelope-invalid',
      prefix: 'Invalid replay operation envelope',
    }),
  );
  const declarations = resolveModels(controller);
  const model = declarations.models[operation.modelName];
  if (model === undefined || model.version !== operation.modelVersion) {
    return yield* makeZerospinError({
      code: 'replay-operation-model-version-unavailable',
      message: `Replay requires the exact model ${operation.modelName}@${operation.modelVersion}`,
    });
  }
  return yield* prepareBoundReplayAppliedOperation({
    operation,
    model,
    preserveSourceTime: isSubscribed(declarations, model.modelName),
  });
});
