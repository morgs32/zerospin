import { isSubscriptionActor } from '@zerospin/core/actor/isSubscriptionActor';
import { makeCommandPayloadCodec } from '@zerospin/core/contracts/makeCommandPayloadCodec';
import type { ICommand } from '@zerospin/core/contracts/types';
import type { IActorSpec } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import {
  SelectionBindingSchema,
  type ISelectionBinding,
} from '@zerospin/core/models/selectionBinding';
import {
  selectionCommandName,
  selectionCommandPayload,
  SelectionInputSchema,
  SelectionPositionSchema,
  type ISelectionInput,
} from '@zerospin/core/models/selectionInput';
import type { IRef } from '@zerospin/core/models/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { aggregateVersionRepoName } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { serviceVersionRepoName } from '../ServiceVersionRepo/serviceVersionRepoName.js';

export const aggregateSelectionBatchLimit = 16;
export const AggregateSelectionBatchSchema = Schema.Struct({
  source: Schema.toType(aggregateVersionRepoName.keyCodec),
  binding: SelectionBindingSchema,
  inputs: Schema.Array(Schema.toType(SelectionInputSchema)).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(aggregateSelectionBatchLimit),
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
});
export const ServiceSelectionDeliverySchema = Schema.Struct({
  binding: SelectionBindingSchema,
  input: Schema.toType(SelectionInputSchema),
  source: Schema.toType(serviceVersionRepoName.keyCodec),
});

export const AggregateSelectionAssignmentsSchema = Schema.Struct({
  source: AggregateSelectionBatchSchema.fields.source,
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

export function matchesActorSelection(
  actor: IActorSpec | undefined,
  input: ISelectionInput,
) {
  if (!isSubscriptionActor(actor)) return false;
  const exposed = actor.exposedModels;
  const { upserted, deleted } = input.changes;
  const selectedModel = ({ modelName, id }: IRef) => {
    const model = exposed[modelName];
    if (!model || !Object.hasOwn(exposed, modelName)) return;
    if (actor.subscribable && !id.startsWith(`${model.abbreviation}_`)) return;
    return model;
  };
  if (!deleted.every(selectedModel)) return false;
  return upserted.every(row => {
    const model = selectedModel(row);
    if (!model || model.version !== row.version) return false;
    // The Chain retains the full payload, even when execution later fails.
    // Reject private fields before assigning a destination position.
    const shape = model.propertiesShape;
    if (!Object.keys(row).every(field => Object.hasOwn(shape, field))) {
      return false;
    }
    // Aggregate publishers deliver complete source rows, including nulls.
    if (!actor.subscribable) return true;
    return Object.keys(shape).every(
      field =>
        Object.hasOwn(row, field) &&
        row[field] !== undefined &&
        (row[field] !== null || shape[field]?.nullable),
    );
  });
}

// Only a fresh admission needs the consuming release's generated System grant.
export function resolveSelectionGrant(props: {
  consumer:
    | ISystemSpec['aggregates'][string]
    | ISystemSpec['services'][string]
    | undefined;
  version: number;
  namespace: string;
}) {
  const { consumer, version, namespace } = props;
  const release = consumer?.releases[version];
  const actorVersion = release?.actors.system;
  const commandName = selectionCommandName(namespace);
  const contractVersion = release?.contracts[commandName];
  if (
    actorVersion === undefined ||
    contractVersion !== version ||
    consumer?.actorVersions.system?.[actorVersion]?.contracts[commandName] !==
      contractVersion
  ) {
    return Effect.fail(makeZerospinError('command-admission-grant-invalid'));
  }
  return Effect.succeed({ actorVersion, commandName, contractVersion });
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

/** A compacted command may require a VersionChain read. Check the actual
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
    const code =
      input._tag === 'Initial'
        ? 'selection-initial-conflict'
        : 'selection-delta-conflict';
    if (
      retained?.kind !== 'actor' ||
      retained.origin !== 'selection' ||
      retained.sourceIndex !== input.sourceIndex ||
      retained.id !== id
    ) {
      return yield* makeZerospinError(code);
    }
    const original = yield* Schema.decodeUnknownEffect(SelectionPayloadSchema)(
      retained.payload,
      { onExcessProperty: 'error' },
    ).pipe(
      mapParseError({
        code,
        prefix: 'Invalid retained selection input',
      }),
    );
    if (
      !isEqual(original.binding, binding) ||
      !isEqual(original.input, input)
    ) {
      return yield* makeZerospinError(code);
    }
  },
);
