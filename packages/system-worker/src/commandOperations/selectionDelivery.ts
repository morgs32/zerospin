import { Validator, type Schema as JsonSchema } from '@cfworker/json-schema';
import { isSubscriptionActor } from '@zerospin/core/actor/isSubscriptionActor';
import type {
  AdmittedAggregateCommandSchema,
  AdmittedServiceCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import type { IActorSpec } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  hasDistinctSelectionRows,
  SelectionInputSchema,
  SelectionPositionSchema,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import type { IRef } from '@zerospin/core/models/types';
import { makeZerospinError } from '@zerospin/error';
import {
  descriptorToJsonEffectSchema,
  PrimitiveKind,
  type IEncodedShape,
} from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { aggregateVersionRepoName } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { serviceVersionRepoName } from '../ServiceVersionRepo/serviceVersionRepoName.js';

export const selectionBatchLimit = 16;
const selectionBatch = {
  binding: SelectionBindingSchema,
  inputs: Schema.Array(Schema.toType(SelectionInputSchema)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(selectionBatchLimit),
    Schema.makeFilter(
      inputs =>
        inputs.length === 1 ||
        inputs.every(
          (input, index) =>
            input._tag === 'Delta' &&
            (index === 0 ||
              input.previousSourceIndex === inputs[index - 1]!.sourceIndex),
        ),
    ),
  ),
};
export const AggregateSelectionBatchSchema = Schema.Struct({
  ...selectionBatch,
  source: Schema.toType(aggregateVersionRepoName.keyCodec),
});
export const ServiceSelectionBatchSchema = Schema.Struct({
  ...selectionBatch,
  source: Schema.toType(serviceVersionRepoName.keyCodec),
});

export const AggregateSelectionAssignmentsSchema = Schema.Struct({
  source: AggregateSelectionBatchSchema.fields.source,
  binding: SelectionBindingSchema,
  through: SelectionPositionSchema,
});
export const ServiceSelectionAssignmentsSchema = Schema.Struct({
  source: ServiceSelectionBatchSchema.fields.source,
  binding: SelectionBindingSchema,
  through: SelectionPositionSchema,
});

const isJsonSchemaObject = Schema.is(Schema.JsonObject);

function publisherField(descriptor: IEncodedShape[string], field: string) {
  if (descriptor.kind === PrimitiveKind.Date) {
    // ResourceEnvelopeJsonCodec decodes only the framework timestamps to
    // Date. Keep authored dates in their JSON wire form so a retry compares
    // equal to the retained command.
    if (field === 'createdAt' || field === 'updatedAt') return Schema.Date;
    return descriptor.nullable
      ? Schema.NullOr(Schema.DateFromString)
      : Schema.DateFromString;
  }
  if (descriptor.kind === PrimitiveKind.Json) {
    const { schema, definitions } = descriptor.schema;
    if (typeof schema !== 'boolean' && !isJsonSchemaObject(schema)) {
      return Schema.Never;
    }
    const root =
      typeof schema === 'boolean' ? schema : { ...schema, $defs: definitions };
    // Dereferencing annotates schema nodes. The accepted declaration is shared
    // by release comparison and every other field validator.
    const validator = new Validator(
      structuredClone(root) as JsonSchema | boolean,
      '2020-12',
    );
    const value = Schema.Json.check(
      Schema.makeFilter(json => validator.validate(json).valid),
    );
    return descriptorToJsonEffectSchema({ ...descriptor, schema: value });
  }
  return descriptorToJsonEffectSchema(descriptor);
}

// An invalid value would occupy its source position permanently. Compile
// the accepted publisher declaration once for all rows sharing the shape.
const publisherChecks = new WeakMap<IEncodedShape, (row: unknown) => boolean>();

function matchesPublisherRow(shape: IEncodedShape, row: unknown) {
  let matches = publisherChecks.get(shape);
  if (!matches) {
    const decode = Schema.decodeUnknownOption(
      Schema.Struct(mapValues(shape, publisherField)),
      { onExcessProperty: 'error' },
    );
    matches = value => decode(value)._tag === 'Some';
    publisherChecks.set(shape, matches);
  }
  return matches(row);
}

export function matchesPublisherSelection(
  actor: IActorSpec | undefined,
  input: ISelectionInput,
) {
  if (
    !isSubscriptionActor(actor) ||
    (input._tag === 'Initial' && input.changes.deleted.length > 0)
  ) {
    return false;
  }
  if (input._tag === 'End') return true;
  const exposed = actor.exposedModels;
  const { upserted, deleted } = input.changes;
  if (!hasDistinctSelectionRows(upserted, deleted)) return false;
  const selectedModel = ({ modelName, id }: IRef) => {
    const model = exposed[modelName];
    if (!model || !Object.hasOwn(exposed, modelName)) return;
    if (!id.startsWith(`${model.abbreviation}_`)) return;
    return model;
  };
  if (!deleted.every(selectedModel)) return false;
  return upserted.every(row => {
    const model = selectedModel(row);
    if (!model || model.version !== row.version) return false;
    return matchesPublisherRow(model.propertiesShape, row);
  });
}

/** Only derived from a source and binding verified against retained declarations. */
function selectionUpdate<S extends { subscription: string }>(
  scope: S,
  input: ISelectionInput,
) {
  if (input._tag === 'End') {
    return { commandName: 'endSubscription', payload: scope } as const;
  }
  return input._tag === 'Initial'
    ? ({
        commandName: 'startSubscription',
        payload: { ...scope, rows: input.changes.upserted },
      } as const)
    : ({
        commandName: 'applySubscriptionDelta',
        payload: {
          ...scope,
          previousSourceIndex: input.previousSourceIndex,
          ...input.changes,
        },
      } as const);
}
export function serviceSubscriptionUpdate(
  binding: ISelectionBinding,
  input: ISelectionInput,
) {
  return {
    serviceName: binding.serviceName,
    origin: 'subscription',
    contractVersion: 1,
    publisherName: binding.aggregateName,
    publisherVersion: binding.aggregateVersion,
    sourceIndex: input.sourceIndex,
    ...selectionUpdate(
      {
        subscription: binding.namespace,
        sourceAggregateId: binding.aggregateId,
      },
      input,
    ),
  } as const;
}
export function aggregateSubscriptionUpdate(
  binding: ISelectionBinding,
  input: ISelectionInput,
) {
  return {
    aggregateName: binding.aggregateName,
    aggregateId: binding.aggregateId,
    origin: 'subscription',
    contractVersion: 1,
    publisherName: binding.serviceName,
    publisherVersion: binding.serviceVersion,
    sourceIndex: input.sourceIndex,
    ...selectionUpdate({ subscription: binding.namespace }, input),
  } as const;
}

/** Check a compacted retry outside the synchronous admission transaction. */
export const checkSelectionRetry = Effect.fn('checkSelectionRetry')(
  function* (props: {
    binding: ISelectionBinding;
    input: ISelectionInput;
    id: string;
    retained:
      | typeof AdmittedAggregateCommandSchema.Type
      | typeof AdmittedServiceCommandSchema.Type
      | null;
  }) {
    const { retained, id, binding, input } = props;
    const code = {
      Initial: 'selection-initial-conflict',
      Delta: 'selection-delta-conflict',
      End: 'selection-end-conflict',
    }[input._tag];
    if (retained?.origin !== 'subscription' || retained.id !== id) {
      return yield* makeZerospinError(code);
    }
    const expected =
      'serviceIndex' in retained
        ? {
            ...serviceSubscriptionUpdate(binding, input),
            serviceIndex: retained.serviceIndex,
          }
        : {
            ...aggregateSubscriptionUpdate(binding, input),
            aggregateIndex: retained.aggregateIndex,
          };
    if (
      !isEqual({ ...expected, id, admittedAt: retained.admittedAt }, retained)
    ) {
      return yield* makeZerospinError(code);
    }
  },
);
