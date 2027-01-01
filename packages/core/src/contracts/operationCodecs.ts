import {
  compileDescriptor,
  makeShapeCodecs,
  PrimitiveKind,
  SafeIntegerSchema,
} from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaParser from 'effect/SchemaParser';
import * as SchemaTransformation from 'effect/SchemaTransformation';
import { mapValues } from 'es-toolkit';

import { makeIdSchema } from '../models/make/makeIdSchema.ts';
import { isModel } from '../models/make/makeModel.ts';
import { storedFields } from '../models/restoreEncodedFields.ts';
import type { IModel, IPortableModelOperation } from '../models/types.ts';

import type { ICreateOperation } from './createOperation.ts';
import type { IDeleteOperation } from './deleteOperation.ts';
import type { IMoveOperation } from './moveOperation.ts';
import type { IAnyOperation } from './types.ts';
import type { IUpdateOperation } from './updateOperation.ts';

export type IModelOperationSchemas<MODEL extends IModel> = Readonly<{
  create: Schema.Codec<
    ICreateOperation<MODEL>,
    IPortableModelOperation<MODEL, 'create'>
  >;
  update: Schema.Codec<
    IUpdateOperation<MODEL>,
    IPortableModelOperation<MODEL, 'update'>
  >;
  delete: Schema.Codec<
    IDeleteOperation<MODEL>,
    IPortableModelOperation<MODEL, 'delete'>
  >;
  move: Schema.Codec<
    IMoveOperation<MODEL>,
    IPortableModelOperation<MODEL, 'move'>
  >;
}>;

export const OperationIndexSchema = SafeIntegerSchema.check(
  Schema.isGreaterThanOrEqualTo(0),
);
const MoveValueSchema = Schema.NullOr(
  Schema.Union([Schema.String, SafeIntegerSchema]),
);
// Replaying a subscription update must preserve the source timestamps.
// Ordinary operations always use the consuming release's own clock.
const SourceTimeSchema = Schema.Struct({
  createdAt: Schema.DateFromString,
  updatedAt: Schema.DateFromString,
});
const codecsByModel = new WeakMap<
  IModel,
  ReturnType<typeof makeOperationCodecs>
>();

const importCodecs = new WeakMap<
  IModel,
  ReturnType<typeof makeOperationCodecs>
>();

function makeOperationCodecs(model: IModel, preserveSourceTime: boolean) {
  const attributes = makeShapeCodecs(model.attributes);
  const resource = makeShapeCodecs(model.propertiesShape);
  const rowPatch = Schema.Struct(
    mapValues(model.attributes, descriptor =>
      Schema.optionalKey(compileDescriptor(descriptor).rowCodec),
    ),
  );
  const writeBody = <S extends Schema.Top>(fields: S) =>
    Schema.fromJsonString(
      preserveSourceTime
        ? Schema.Struct({ attributes: fields, sourceTime: SourceTimeSchema })
        : Schema.Struct({ attributes: fields }),
    );
  const create = writeBody(attributes.portableCompleteCodec);
  const update = writeBody(attributes.portablePatchCodec);
  const remove = Schema.fromJsonString(
    Schema.Struct({}).check(
      Schema.makeFilter(
        body =>
          Object.keys(body).length === 0 ||
          'Delete operation body must be empty',
      ),
    ),
  );
  const moveType = Schema.Struct({
    property: Schema.String,
    prevId: MoveValueSchema,
    nextId: MoveValueSchema,
  }).check(Schema.makeFilter(body => validateMoveValues(model, body)));
  const moveInverseType = Schema.Struct({
    property: Schema.String,
    prevId: MoveValueSchema,
  }).check(Schema.makeFilter(body => validateMoveValues(model, body)));
  const move = Schema.fromJsonString(moveType);
  const createInverse = Schema.fromJsonString(Schema.Null);
  const updateInverse = Schema.fromJsonString(
    Schema.NullOr(Schema.Struct({ attributes: attributes.portablePatchCodec })),
  );
  const deleteInverse = Schema.fromJsonString(
    Schema.NullOr(Schema.Struct({ resource: model.resourceJsonCodec })),
  );
  const moveInverse = Schema.fromJsonString(Schema.NullOr(moveInverseType));
  const resourceId = makeIdSchema(model);
  const stored = {
    create: portableModelOperation(
      model,
      'create',
      writeBody(storedFields(attributes.portableCompleteCodec)),
    ),
    update: portableModelOperation(
      model,
      'update',
      writeBody(storedFields(attributes.portablePatchCodec)),
    ),
    updateInverse: Schema.fromJsonString(
      Schema.NullOr(
        Schema.Struct({
          attributes: storedFields(attributes.portablePatchCodec),
        }),
      ),
    ),
    deleteInverse: Schema.fromJsonString(
      Schema.NullOr(
        Schema.Struct({ resource: storedFields(model.resourceJsonCodec) }),
      ),
    ),
  };
  const appliedBodies = Schema.Union([
    Schema.Struct({
      resourceId,
      operationName: Schema.Literal('create'),
      body: create,
      inverseOperation: createInverse,
    }),
    Schema.Struct({
      resourceId,
      operationName: Schema.Literal('update'),
      body: update,
      inverseOperation: updateInverse,
    }).check(
      Schema.makeFilter(
        value =>
          value.inverseOperation === null ||
          sameKeys(value.body.attributes, value.inverseOperation.attributes) ||
          'Update inverse must contain precisely the changed attributes',
      ),
    ),
    Schema.Struct({
      resourceId,
      operationName: Schema.Literal('delete'),
      body: remove,
      inverseOperation: deleteInverse,
    }).check(
      Schema.makeFilter(
        value =>
          value.inverseOperation === null ||
          (value.inverseOperation.resource.id === value.resourceId &&
            value.inverseOperation.resource.modelName === model.modelName &&
            value.inverseOperation.resource.version === model.version) ||
          'Delete inverse must restore the exact model resource',
      ),
    ),
    Schema.Struct({
      resourceId,
      operationName: Schema.Literal('move'),
      body: move,
      inverseOperation: moveInverse,
    }).check(
      Schema.makeFilter(
        value =>
          value.inverseOperation === null ||
          value.inverseOperation.property === value.body.property ||
          'Move inverse must restore the moved property',
      ),
    ),
  ]);
  const operations = {
    create: makeCompleteOperationCodec(model, 'create', create),
    update: makeCompleteOperationCodec(model, 'update', update),
    delete: makeCompleteOperationCodec(model, 'delete', remove),
    move: makeCompleteOperationCodec(model, 'move', move),
  };
  return {
    operations,
    stored,
    attributes,
    resource,
    rowPatch,
    create,
    update,
    delete: remove,
    move,
    moveType,
    moveInverseType,
    createInverse,
    updateInverse,
    deleteInverse,
    moveInverse,
    appliedBodies,
  };
}

export function portableModelOperation<
  const N extends string,
  S extends Schema.Top,
>(
  model: Pick<IModel, 'modelName' | 'version' | 'abbreviation'>,
  operationName: N,
  body: S,
) {
  return Schema.Struct({
    modelName: Schema.Literal(model.modelName),
    modelVersion: Schema.Literal(model.version),
    operationName: Schema.Literal(operationName),
    resourceId: makeIdSchema(model),
    body,
  });
}

function makeCompleteOperationCodec(
  model: IModel,
  operationName: 'create' | 'update' | 'delete' | 'move',
  body: Schema.Codec<object, string>,
  selection = false,
) {
  const domain = Schema.Struct({
    model: Schema.declare((value): value is IModel => value === model),
    modelVersion: Schema.Literal(model.version),
    operationName: Schema.Literal(operationName),
    resourceId: makeIdSchema(model),
    body: Schema.toType(body),
    // Only subscription writes carry the source columns through batch
    // validation. They are consumed by applyOperationTx, never added to history.
    ...(selection
      ? { encodedAttributes: Schema.Record(Schema.String, Schema.Unknown) }
      : {}),
  });
  const ownedDomain = Schema.declareConstructor<typeof domain.Type>()(
    [domain],
    ([codec]) =>
      (value, _ast, options) =>
        SchemaParser.decodeUnknownEffect(codec)(value, options).pipe(
          Effect.map(operation =>
            Object.freeze({
              ...operation,
              body: structuredClone(operation.body),
            }),
          ),
        ),
  );
  const portable = portableModelOperation(model, operationName, body);
  const codec = portable.pipe(
    Schema.decodeTo(
      ownedDomain,
      SchemaTransformation.transform({
        decode: operation => ({
          model,
          modelVersion: operation.modelVersion,
          operationName: operation.operationName,
          resourceId: operation.resourceId,
          body: operation.body,
        }),
        encode: operation => ({
          modelName: model.modelName,
          modelVersion: operation.modelVersion,
          operationName: operation.operationName,
          resourceId: operation.resourceId,
          body: operation.body,
        }),
      }),
    ),
  );
  return codec;
}

function sameKeys(left: object, right: object): boolean {
  return (
    JSON.stringify(Object.keys(left).sort()) ===
    JSON.stringify(Object.keys(right).sort())
  );
}

function validateMoveValues(
  model: IModel,
  body: {
    property: string;
    prevId: string | number | null;
    nextId?: string | number | null;
  },
): true | string {
  const descriptor = model.attributes[body.property];
  if (
    descriptor === undefined ||
    (descriptor.kind !== PrimitiveKind.Cursor &&
      descriptor.references === undefined)
  ) {
    return `Move property "${body.property}" must be an authored cursor or reference attribute`;
  }
  const valueSchema = compileDescriptor(descriptor).decodedSchema;
  if (
    !Schema.is(valueSchema)(body.prevId) ||
    ('nextId' in body && !Schema.is(valueSchema)(body.nextId))
  ) {
    return `Move values must satisfy "${model.modelName}.${body.property}"`;
  }
  return true;
}

// The subscription update supplies both the decoded attributes and the verified
// publisher columns. Publication and replay only see the portable body.
export function selectionOperationSchemas<MODEL extends IModel>(
  model: MODEL,
): IModelOperationSchemas<MODEL>;
export function selectionOperationSchemas(model: IModel): unknown {
  const { operations, create, update } = operationCodecs(model, true);
  return {
    ...operations,
    create: makeCompleteOperationCodec(model, 'create', create, true),
    update: makeCompleteOperationCodec(model, 'update', update, true),
  };
}

// The command's operation leaf has already checked whether sourceTime is allowed.
export function boundOperationCodecs(operation: IAnyOperation) {
  return operationCodecs(operation.model, 'sourceTime' in operation.body);
}

/** Only subscription writes require the source timestamps in their stored operations. */
export function operationCodecs<MODEL extends IModel>(
  model: MODEL,
  preserveSourceTime?: boolean,
): Omit<ReturnType<typeof makeOperationCodecs>, 'operations'> & {
  readonly operations: IModelOperationSchemas<MODEL>;
};
export function operationCodecs(
  model: IModel,
  preserveSourceTime = false,
): unknown {
  const cache = preserveSourceTime ? importCodecs : codecsByModel;
  if (!isModel(model)) {
    throw new Error('Operation codecs require a completed Model version');
  }
  let codecs = cache.get(model);
  if (codecs === undefined) {
    codecs = makeOperationCodecs(model, preserveSourceTime);
    cache.set(model, codecs);
  }
  return codecs;
}
