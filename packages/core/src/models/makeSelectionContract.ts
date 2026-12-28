import { makeZerospinError, mapParseError } from '@zerospin/error';
import type { IInferIdFromAbbreviation, IShape } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import type { IContractDefinition } from '../contracts/definition.ts';
import { makeContract } from '../contracts/make/makeContract.ts';
import { modelOperationDefinitions } from '../contracts/modelOperationDefinitions.ts';

import { ResourceEnvelopeJsonCodec } from './ResourceEnvelopeJsonCodec.ts';
import { selectionCommandPayload } from './selectionInput.ts';
import type { IModel, IModelOperations } from './types.ts';

type ISelectionOperations = Record<
  `create_${string}`,
  IModelOperations<IModel<IShape>>['create']
> &
  Record<`update_${string}`, IModelOperations<IModel<IShape>>['update']> &
  Record<`remove_${string}`, IModelOperations<IModel<IShape>>['delete']>;

export type ISelectionModel = {
  model: IModel<IShape>;
  exposed: IModel;
};

function hasModelPrefix(
  model: IModel,
  id: unknown,
): id is IInferIdFromAbbreviation {
  return typeof id === 'string' && id.startsWith(`${model.abbreviation}_`);
}

/** A namespace owns one System command. All recorded model operations
 * therefore share the VersionRepo evaluation savepoint and outcome. */
export function makeSelectionContract<
  DEFINITION extends IContractDefinition,
>(props: {
  definition: DEFINITION;
  selection: Record<string, ISelectionModel>;
  initialWhere: (aggregateId: string) => { aggregateId?: { eq: string } };
  address: (
    model: IModel,
    id: IInferIdFromAbbreviation,
    aggregateId: string,
  ) => {
    resourceId: IInferIdFromAbbreviation;
    fields: Record<string, string>;
  };
}) {
  const { definition, selection, initialWhere, address } = props;
  const operations: ISelectionOperations = Object.create(null);
  const models = mapValues(selection, ({ model }, name) => {
    const definitions = modelOperationDefinitions(model);
    operations[`create_${name}`] = definitions.create;
    operations[`update_${name}`] = definitions.update;
    operations[`remove_${name}`] = definitions.delete;
    return { model, fields: Object.keys(model.attributes) };
  });
  return makeContract({
    definition,
    version: 1,
    payload: selectionCommandPayload,
    models,
    operations,
    program: Effect.fn(definition.name)(function* (input) {
      const { db, payload, operations } = input;
      const { aggregateId } = payload.binding;
      const { upserted, deleted } = payload.input.changes;
      // A branch may already contain rows from a different subscription.
      // Initial replaces the entire binding, even for models with no rows.
      const retained =
        payload.input._tag === 'Initial'
          ? mapValues(selection, () => new Set<string>())
          : undefined;
      for (const { id, modelName } of deleted) {
        const entry = selection[modelName];
        if (!entry || !hasModelPrefix(entry.model, id)) {
          return yield* makeZerospinError(
            'projection-projected-resource-invalid',
          );
        }
        if (retained) continue;
        const { model } = entry;
        const { resourceId } = address(model, id, aggregateId);
        if (yield* db.findFirst(model, { where: { id: { eq: resourceId } } })) {
          yield* operations[`remove_${modelName}`]!({ resourceId });
        }
      }
      for (const resource of upserted) {
        const { modelName, id } = resource;
        const entry = selection[modelName];
        if (!entry || !hasModelPrefix(entry.model, id)) {
          return yield* makeZerospinError(
            'projection-projected-resource-invalid',
          );
        }
        const { model, exposed } = entry;
        const decoded = yield* Schema.encodeEffect(ResourceEnvelopeJsonCodec)(
          resource,
        ).pipe(
          Effect.flatMap(row =>
            Schema.decodeUnknownEffect(exposed.resourceJsonCodec)(row, {
              onExcessProperty: 'error',
            }),
          ),
          mapParseError({
            code: 'projection-projected-resource-invalid',
            prefix: 'Invalid published resource',
          }),
        );
        const { resourceId, fields } = address(model, id, aggregateId);
        retained?.[modelName]!.add(resourceId);
        const attributes = {
          ...pick(decoded, Object.keys(exposed.attributes)),
          ...fields,
        };
        const current = yield* db.findFirst(model, {
          where: { id: { eq: resourceId } },
        });
        if (!current) {
          yield* operations[`create_${modelName}`]!({ resourceId, attributes });
        } else if (
          !isEqual(pick(current, Object.keys(model.attributes)), attributes)
        ) {
          yield* operations[`update_${modelName}`]!({ resourceId, attributes });
        }
      }
      if (!retained) return;
      for (const { model } of Object.values(selection)) {
        const rows = yield* db.findMany(model, {
          where: initialWhere(aggregateId),
          columns: { id: true },
          orderBy: { id: 'asc' },
        });
        for (const { id } of rows) {
          if (!hasModelPrefix(model, id)) {
            return yield* makeZerospinError(
              'projection-projected-resource-invalid',
            );
          }
          if (!retained[model.modelName]!.has(id)) {
            yield* operations[`remove_${model.modelName}`]!({ resourceId: id });
          }
        }
      }
    }),
  });
}
