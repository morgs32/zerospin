import { mapParseError } from '@zerospin/error';
import { makeEffectSchema } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { getByKeyOrThrow } from '../../utils/getByKeyOrThrow.ts';
import { getGraph } from '../getGraph.ts';
import type { ISelectionDb } from '../makeSelection.ts';
import { ResourceEnvelopeJsonCodec } from '../ResourceEnvelopeJsonCodec.ts';
import type { IAnyModels, IEncodedResourceShape } from '../types.ts';

/** Validate only the exposed columns and forward their stored encodings. */
export const readSelectedResources = Effect.fn('readSelectedResources')(
  function* ({
    db,
    models,
    exposedModels,
    selections,
    identity,
  }: Omit<Parameters<typeof getGraph>[0], 'identity' | 'db'> & {
    db: ISelectionDb;
    exposedModels: IAnyModels;
  } & {
    identity?: Parameters<typeof getGraph>[0]['identity'] | undefined;
  }) {
    const selected = getGraph({
      db,
      models,
      selections,
      identity: identity ?? {},
    });
    const nextGraph: IEncodedResourceShape[] = [];
    for (const resource of selected) {
      const model = yield* getByKeyOrThrow({
        record: exposedModels,
        key: resource.modelName,
        recordKind: 'actor exposed models',
      });
      const encoded = mapValues(
        model.propertiesShape,
        (_descriptor, field) => resource[String(field)],
      );
      yield* Schema.decodeUnknownEffect(
        makeEffectSchema(model.propertiesShape),
      )(encoded).pipe(
        Effect.flatMap(row =>
          Schema.decodeUnknownEffect(Schema.toType(model.resourceJsonCodec))(
            row,
          ),
        ),
        mapParseError({
          code: 'projection-projected-resource-invalid',
          prefix: 'Invalid selected resource',
        }),
      );
      nextGraph.push(
        yield* Schema.decodeUnknownEffect(
          Schema.toType(ResourceEnvelopeJsonCodec),
        )(encoded).pipe(
          mapParseError({
            code: 'projection-projected-resource-invalid',
            prefix: 'Invalid selected resource',
          }),
        ),
      );
    }

    return nextGraph;
  },
);
