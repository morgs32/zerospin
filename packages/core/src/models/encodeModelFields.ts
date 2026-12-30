import { makeZerospinError, mapParseError } from '@zerospin/error';
import { PrimitiveKind } from '@zerospin/shapes';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import type { IModel } from './types.ts';

/* The model has already checked the scalar types and removed omitted fields.
 * Encode copies so an authored codec cannot mutate the values we compare.
 * Keep SQLite work outside this error boundary.
 */
export const encodeModelFields = Effect.fn('encodeModelFields')(
  function* (props: {
    model: IModel;
    fields: Readonly<Record<string, unknown>>;
  }) {
    const { model, fields } = props;
    const encoded: Record<string, unknown> = { ...fields };
    for (const key of Object.keys(fields)) {
      if (model.attributes[key]?.kind !== PrimitiveKind.Json) continue;
      const codec = model.attributesSchema.fields[key]!;
      const value = fields[key];
      const code = 'operation-json-codec-invalid';
      const message = `Cannot preserve JSON attribute "${model.modelName}.${key}"`;
      encoded[key] = yield* Effect.gen(function* () {
        const stored = yield* Schema.encodeUnknownEffect(codec)(
          structuredClone(value),
        );
        const decoded = yield* Schema.decodeUnknownEffect(codec)(stored);
        return { stored, decoded };
      }).pipe(
        Effect.updateContext<never, never>(() => Context.empty()),
        mapParseError({ code, prefix: message }),
        Effect.catchDefect(() =>
          Effect.fail(makeZerospinError({ code, message })),
        ),
        Effect.flatMap(({ stored, decoded }) =>
          isEqual(value, decoded)
            ? Effect.succeed(stored)
            : Effect.fail(makeZerospinError({ code, message })),
        ),
      );
    }
    return encoded;
  },
);
