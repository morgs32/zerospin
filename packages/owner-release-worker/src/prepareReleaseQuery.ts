import { compileReadQuery } from '@zerospin/core/models/reads/compileReadQuery';
import { ReadQuerySchema } from '@zerospin/core/models/reads/ReadQuerySchema';
import type { IModelDeclarations } from '@zerospin/core/models/selectionModels';
import { ensureZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

/** The schema leaves read options open. Compile against the Repo's own models before startup or pinning. */
export function prepareReleaseQuery(props: {
  input: unknown;
  release: IModelDeclarations;
  code: string;
}) {
  const { input, release, code } = props;
  return Effect.runSync(
    Schema.decodeUnknownEffect(ReadQuerySchema)(input, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({ code, prefix: 'Invalid release query' }),
      Effect.flatMap(query =>
        Effect.try({
          try: () => compileReadQuery({ ...release, query }),
          catch: error => ensureZerospinError({ code, error }),
        }),
      ),
      Effect.result,
    ),
  );
}
