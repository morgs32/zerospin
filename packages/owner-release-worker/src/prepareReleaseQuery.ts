import { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import { ReadQuerySchema } from '@zerospin/core/models/reads/ReadQuerySchema';
import type { IAnyModels } from '@zerospin/core/models/types';
import { ensureZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/** The schema leaves read options open. Compile against the Repo's own models before startup or pinning. */
export function prepareReleaseQuery(props: {
  input: unknown;
  models: IAnyModels;
  code: string;
}) {
  const { input, models, code } = props;
  return Effect.runSync(
    Schema.decodeUnknownEffect(ReadQuerySchema)(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({ code, prefix: 'Invalid release query' }),
      Effect.flatMap(query =>
        Effect.try({
          try: () => compileReadQuery({ models, query }),
          catch: error => ensureZerospinError({ code, error }),
        }),
      ),
      Effect.result,
    ),
  );
}
