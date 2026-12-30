import { makeZerospinError, mapParseError } from '@zerospin/error';
import type { IInferIdFromAbbreviation, IShape } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapKeys, mapValues, pick } from 'es-toolkit';

import type { IContractDefinition } from '../contracts/definition.ts';
import { makeContract } from '../contracts/make/makeContract.ts';
import { modelOperationDefinitions } from '../contracts/modelOperationDefinitions.ts';

import { ResourceEnvelopeJsonCodec } from './ResourceEnvelopeJsonCodec.ts';
import { selectionCommandPayload } from './selectionInput.ts';
import {
  aggregateSelectionRange,
  isAggregateSelectionModel,
} from './selectionModels.ts';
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

function selectionFilter(
  model: IModel,
  aggregateId: string,
  id: IInferIdFromAbbreviation,
) {
  return isAggregateSelectionModel(model)
    ? model.whereSource({ aggregateId, id })
    : { id: { eq: id } };
}

/** A namespace owns one System command. All recorded model operations
 * therefore share the VersionRepo evaluation savepoint and outcome. */
export function makeSelectionContract<
  DEFINITION extends IContractDefinition,
>(props: {
  definition: DEFINITION;
  version: number;
  selection: Record<string, ISelectionModel>;
}) {
  const { definition, selection } = props;
  const operations: ISelectionOperations = Object.create(null);
  const models = mapValues(
    mapKeys(selection, ({ model }) => model.modelName),
    ({ model }) => {
      const name = model.modelName;
      const definitions = modelOperationDefinitions(model);
      operations[`create_${name}`] = definitions.create;
      operations[`update_${name}`] = definitions.update;
      operations[`remove_${name}`] = definitions.delete;
      const fields = Object.keys(model.attributes);
      if (isAggregateSelectionModel(model)) {
        fields.push('createdAt', 'updatedAt');
      }
      return { model, fields };
    },
  );
  return makeContract({
    definition,
    version: props.version,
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
        const where = selectionFilter(model, aggregateId, id);
        if (yield* db.findFirst(model, { where })) {
          yield* operations[`remove_${model.modelName}`]!({
            resourceId: where.id.eq,
          });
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
            prefix: 'Invalid selected resource',
          }),
        );
        const where = selectionFilter(model, aggregateId, id);
        const resourceId = where.id.eq;
        retained?.[modelName]!.add(resourceId);
        const attributes = pick(decoded, Object.keys(exposed.attributes));
        const write = { resourceId, attributes };
        const sourceTime = isAggregateSelectionModel(model)
          ? { createdAt: decoded.createdAt, updatedAt: decoded.updatedAt }
          : undefined;
        const operation = sourceTime ? { ...write, sourceTime } : write;
        const current = yield* db.findFirst(model, { where });
        if (!current) {
          yield* operations[`create_${model.modelName}`]!(operation);
        } else if (
          !isEqual(pick(current, Object.keys(model.attributes)), attributes) ||
          (sourceTime &&
            !isEqual(pick(current, ['createdAt', 'updatedAt']), sourceTime))
        ) {
          yield* operations[`update_${model.modelName}`]!(operation);
        }
      }
      if (!retained) return;
      for (const { model, exposed } of Object.values(selection)) {
        const rows = yield* db.findMany(model, {
          where: isAggregateSelectionModel(model)
            ? aggregateSelectionRange(model, aggregateId)
            : {},
          columns: { id: true },
          orderBy: { id: 'asc' },
        });
        for (const { id } of rows) {
          if (!hasModelPrefix(model, id)) {
            return yield* makeZerospinError(
              'projection-projected-resource-invalid',
            );
          }
          const resourceId = selectionFilter(model, aggregateId, id).id.eq;
          if (!retained[exposed.modelName]!.has(resourceId)) {
            yield* operations[`remove_${model.modelName}`]!({ resourceId });
          }
        }
      }
    }),
  });
}
