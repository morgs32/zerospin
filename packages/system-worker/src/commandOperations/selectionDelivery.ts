import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import type { ICommand } from '@zerospin/core/contracts/types';
import type { IActorSpec } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandPayload,
  SelectionInputSchema,
  SelectionPositionSchema,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { aggregateVersionRepoName } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { serviceVersionRepoName } from '../ServiceVersionRepo/serviceVersionRepoName.js';

const selectionDelivery = {
  binding: SelectionBindingSchema,
  input: Schema.toType(SelectionInputSchema),
};
export const AggregateSelectionDeliverySchema = Schema.Struct({
  ...selectionDelivery,
  source: Schema.toType(aggregateVersionRepoName.keyCodec),
});
export const ServiceSelectionDeliverySchema = Schema.Struct({
  ...selectionDelivery,
  source: Schema.toType(serviceVersionRepoName.keyCodec),
});

export const AggregateSelectionAssignmentsSchema = Schema.Struct({
  source: AggregateSelectionDeliverySchema.fields.source,
  binding: SelectionBindingSchema,
  through: SelectionPositionSchema,
});
export const ServiceSelectionAssignmentsSchema = Schema.Struct({
  source: ServiceSelectionDeliverySchema.fields.source,
  binding: SelectionBindingSchema,
  through: SelectionPositionSchema,
});

export const SelectionPayloadSchema = makeCommandPayloadCodec(
  selectionCommandPayload,
);

export function matchesPublication(
  actor: IActorSpec | undefined,
  input: ISelectionInput,
) {
  const exposed = actor?.publication?.exposedModels;
  const { upserted, deleted } = input.changes;
  return (
    exposed !== undefined &&
    upserted.every(row => exposed[row.modelName]?.version === row.version) &&
    deleted.every(row => Object.hasOwn(exposed, row.modelName))
  );
}

export function encodeSelectionPayload(
  binding: ISelectionBinding,
  input: ISelectionInput,
) {
  return Schema.encodeEffect(SelectionPayloadSchema)({ binding, input }).pipe(
    mapParseError({
      code: 'encode-command-payload-failed',
      prefix: 'Invalid selection input',
    }),
  );
}

/** A compacted delta may require a VersionChain read. Check the actual
 * retained input after releasing the synchronous admission transaction. */
export const checkSelectionRetry = Effect.fn('checkSelectionRetry')(
  function* (props: {
    binding: ISelectionBinding;
    input: ISelectionInput;
    id: ICommand['id'];
    retained:
      | (ICommand & { kind: string; origin?: string; sourceIndex?: number })
      | null;
  }) {
    const { retained, id, binding, input } = props;
    if (
      retained?.kind !== 'actor' ||
      retained.origin !== 'selection' ||
      retained.sourceIndex !== input.sourceIndex ||
      retained.id !== id
    ) {
      return yield* makeZerospinError('selection-delta-conflict');
    }
    const original = yield* Schema.decodeUnknownEffect(SelectionPayloadSchema)(
      retained.payload,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code: 'selection-delta-conflict',
        prefix: 'Invalid retained selection input',
      }),
    );
    if (
      !isEqual(original.binding, binding) ||
      !isEqual(original.input, input)
    ) {
      return yield* makeZerospinError('selection-delta-conflict');
    }
  },
);
