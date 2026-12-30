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
import { aggregateSelectionRange, whereSource } from './selectionModels.ts';
import type {
  IAnyModels,
  IDecodedResource,
  IModel,
  IModelOperations,
} from './types.ts';

type ISelectionOperations = Record<
  `create_${string}`,
  IModelOperations<IModel<IShape>>['create']
> &
  Record<`update_${string}`, IModelOperations<IModel<IShape>>['update']> &
  Record<`remove_${string}`, IModelOperations<IModel<IShape>>['delete']>;

function hasModelPrefix(
  model: IModel,
  id: unknown,
): id is IInferIdFromAbbreviation {
  return typeof id === 'string' && id.startsWith(`${model.abbreviation}_`);
}

export function bindAggregateSelection(model: IModel<IShape>) {
  return {
    model,
    definitions: modelOperationDefinitions(model, true),
    fields: [...Object.keys(model.attributes), 'createdAt', 'updatedAt'],
    whereSource: (props: {
      aggregateId: string;
      id: IInferIdFromAbbreviation;
    }) => whereSource(model, props),
    whereBinding: (aggregateId: string) =>
      aggregateSelectionRange(model, aggregateId),
    timestamps: (resource: IDecodedResource) => ({
      sourceTime: pick(resource, ['createdAt', 'updatedAt']),
    }),
  };
}

export function bindServiceSelection(model: IModel<IShape>) {
  return {
    model,
    definitions: modelOperationDefinitions(model),
    fields: Object.keys(model.attributes),
    whereSource(props: { id: IInferIdFromAbbreviation }) {
      const { id } = props;
      return { id: { eq: id } };
    },
    whereBinding: () => ({}),
    timestamps: () => ({}),
  };
}

/** Each subscription owns one System command. All recorded model operations
 * therefore share the VersionRepo evaluation savepoint and outcome. */
export function makeSelectionContract<
  DEFINITION extends IContractDefinition,
>(props: {
  definition: DEFINITION;
  version: number;
  selection: IAnyModels;
  bind: typeof bindServiceSelection | typeof bindAggregateSelection;
}) {
  const { definition, version, selection: sources, bind } = props;
  const selection = mapValues(sources, model => bind(model));
  const operations: ISelectionOperations = Object.create(null);
  const models = mapValues(
    selection,
    ({ model, fields, definitions }, name) => {
      operations[`create_${name}`] = definitions.create;
      operations[`update_${name}`] = definitions.update;
      operations[`remove_${name}`] = definitions.delete;
      return { model, fields };
    },
  );
  return makeContract({
    definition,
    version,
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
        const where = entry.whereSource({ aggregateId, id });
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
        const { model } = entry;
        const decoded = yield* Schema.encodeEffect(ResourceEnvelopeJsonCodec)(
          resource,
        ).pipe(
          Effect.flatMap(row =>
            Schema.decodeUnknownEffect(model.resourceJsonCodec)(row, {
              onExcessProperty: 'error',
            }),
          ),
          mapParseError({
            code: 'projection-projected-resource-invalid',
            prefix: 'Invalid selected resource',
          }),
        );
        const where = entry.whereSource({ aggregateId, id });
        const resourceId = where.id.eq;
        retained?.[modelName]!.add(resourceId);
        const attributes = pick(decoded, Object.keys(model.attributes));
        const operation = {
          resourceId,
          attributes,
          ...entry.timestamps(decoded),
        };
        const current = yield* db.findFirst(model, { where });
        if (!current) {
          yield* operations[`create_${model.modelName}`]!(operation);
        } else if (
          !isEqual(pick(current, entry.fields), pick(decoded, entry.fields))
        ) {
          yield* operations[`update_${model.modelName}`]!(operation);
        }
      }
      if (!retained) return;
      for (const entry of Object.values(selection)) {
        const { model } = entry;
        const rows = yield* db.findMany(model, {
          where: entry.whereBinding(aggregateId),
          columns: { id: true },
          orderBy: { id: 'asc' },
        });
        for (const { id } of rows) {
          if (!hasModelPrefix(model, id)) {
            return yield* makeZerospinError(
              'projection-projected-resource-invalid',
            );
          }
          const resourceId = entry.whereSource({ aggregateId, id }).id.eq;
          if (!retained[model.modelName]!.has(resourceId)) {
            yield* operations[`remove_${model.modelName}`]!({ resourceId });
          }
        }
      }
    }),
  });
}
