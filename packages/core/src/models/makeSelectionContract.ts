import { makeZerospinError, mapParseError } from '@zerospin/error';
import type { IInferIdFromAbbreviation, IShape } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues, pick } from 'es-toolkit';

import type { IContractDefinition } from '../contracts/definition.ts';
import { makeContract } from '../contracts/make/makeContract.ts';
import { modelOperationDefinitions } from '../contracts/modelOperationDefinitions.ts';
import type { IProjectedReadModels } from '../contracts/readProjection.ts';
import type {
  IContractInput,
  IContractProgramInput,
} from '../contracts/types.ts';

import { ResourceEnvelopeJsonCodec } from './ResourceEnvelopeJsonCodec.ts';
import { restoreEncodedFields } from './restoreEncodedFields.ts';
import { selectionCommandPayload } from './selectionInput.ts';
import { aggregateSelectionRange, whereSource } from './selectionModels.ts';
import type {
  IAnyModels,
  IEncodedResourceShape,
  IModel,
  IModelOperations,
  IRef,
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
    whereSource: ({
      aggregateId,
      id,
    }: {
      aggregateId: string | undefined;
      id: IInferIdFromAbbreviation;
    }) =>
      whereSource(model, {
        aggregateId: requireSourceAggregateId(aggregateId),
        id,
      }),
    whereBinding: (aggregateId: string | undefined) =>
      aggregateSelectionRange(model, requireSourceAggregateId(aggregateId)),
  };
}

function requireSourceAggregateId(aggregateId: string | undefined) {
  if (!aggregateId)
    throw new Error('Aggregate selection requires a source Aggregate ID');
  return aggregateId;
}

export function bindServiceSelection() {
  return {
    whereSource(props: { id: IInferIdFromAbbreviation }) {
      const { id } = props;
      return { id: { eq: id } };
    },
    whereBinding: () => ({}),
  };
}

/** Each subscription owns one internal command. All recorded model operations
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
  const { models, operations, record } = selectionModelProgram(sources, bind);
  return makeContract({
    definition,
    version,
    payload: selectionCommandPayload,
    models,
    operations,
    program: Effect.fn(definition.name)(function* (input) {
      const { payload } = input;
      yield* record(input, {
        aggregateId: payload.binding.aggregateId,
        replace: payload.input._tag === 'Initial',
        ...payload.input.changes,
      });
    }),
  });
}

export function selectionModelProgram(
  sources: IAnyModels,
  bind: typeof bindServiceSelection | typeof bindAggregateSelection,
) {
  const selection = mapValues(sources, (model: IModel<IShape>) => ({
    model,
    definitions: modelOperationDefinitions(model, true),
    fields: [...Object.keys(model.attributes), 'createdAt', 'updatedAt'],
    ...bind(model),
  }));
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
  const record = Effect.fn('recordSelectionOperations')(function* (
    {
      db,
      operations,
    }: Pick<
      IContractProgramInput<
        IContractInput<IShape, IProjectedReadModels<typeof models>>,
        ISelectionOperations
      >,
      'db' | 'operations'
    >,
    changes: {
      aggregateId: string | undefined;
      replace: boolean;
      upserted: readonly IEncodedResourceShape[];
      deleted: readonly IRef[];
    },
  ) {
    const { aggregateId, upserted, deleted, replace } = changes;
    // A snapshot replaces every model in the source scope, even when empty.
    const retained = replace
      ? mapValues(selection, () => new Set<string>())
      : undefined;
    for (const { id, modelName } of deleted) {
      const entry = Object.hasOwn(selection, modelName)
        ? selection[modelName]
        : undefined;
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
      const entry = Object.hasOwn(selection, modelName)
        ? selection[modelName]
        : undefined;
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
        encodedAttributes: restoreEncodedFields(model, {
          encoded: resource,
          decoded: attributes,
        }),
        sourceTime: pick(decoded, ['createdAt', 'updatedAt']),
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
  });
  return { models, operations, record };
}
