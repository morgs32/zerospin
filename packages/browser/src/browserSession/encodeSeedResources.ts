import { encodeRowAsResource } from '@zerospin/core/models/encodeRowAsResource';
import {
  aggregateSelectionKey,
  aggregateSourceModel,
} from '@zerospin/core/models/selectionModels';
import type { INodeSessionModels } from '@zerospin/core/Node/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import type { ILocalSessionResources } from './decodeSessionInputs.ts';

const AggregateSeed = Schema.Struct({
  aggregateId: Schema.NonEmptyString,
  resource: Schema.Record(Schema.String, Schema.Unknown),
});

/** Bind each seed to the Session's exact model before it reaches storage or the SharedWorker. */
export const encodeSeedResources = Effect.fn('encodeSeedResources')(
  function* (props: {
    sessionDefinition: INodeSessionModels;
    resources: ILocalSessionResources;
    invalidModelCode:
      | 'mock-session-resource-model-invalid'
      | 'standalone-resource-model-invalid';
  }) {
    const {
      sessionDefinition: { models, aggregateModels },
      resources,
      invalidModelCode,
    } = props;
    const seeds = mapValues(resources ?? {}, (rows, name) => ({
      model: models[name],
      rows,
    }));
    const encoded = [];
    for (const { model, rows } of Object.values(seeds)) {
      if (!model) return yield* makeZerospinError(invalidModelCode);
      const source = aggregateSourceModel(aggregateModels, model.modelName);
      for (const seed of rows) {
        const selected = source
          ? Schema.decodeUnknownSync(AggregateSeed, {
              onExcessProperty: 'error',
            })(seed)
          : undefined;
        const row = selected?.resource ?? seed;
        if (
          typeof row.id !== 'string' ||
          row.modelName !== model.modelName ||
          row.version !== model.version
        ) {
          return yield* makeZerospinError(invalidModelCode);
        }
        const resource = yield* encodeRowAsResource(model, row);
        encoded.push({
          model,
          resource: selected
            ? {
                ...resource,
                id: aggregateSelectionKey(model, selected.aggregateId, row.id),
              }
            : resource,
        });
      }
    }
    return encoded;
  },
);
