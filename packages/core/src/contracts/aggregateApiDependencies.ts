import type { IAnyError, IResult } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';

export type IAggregateApiDependencies = Readonly<
  Record<string, IAnyAggregateRelease>
>;

export type IBoundAggregateApis<D extends IAggregateApiDependencies> = {
  readonly [K in keyof D]: (aggregateId: string) => {
    readonly [M in keyof D[K]['api']]: (
      input: D[K]['api'][M]['input']['Encoded'],
    ) => Effect.Effect<
      IResult<
        Effect.Success<ReturnType<D[K]['api'][M]['execute']>>,
        Effect.Error<ReturnType<D[K]['api'][M]['execute']>>
      >,
      IAnyError
    >;
  };
};

export interface IAggregateApiRead {
  (
    alias: string,
    release: IAnyAggregateRelease,
    aggregateId: string,
    method: string,
    input: unknown,
  ): Effect.Effect<IResult, IAnyError>;
}

/** Addressing a provider and constructing a method Effect are both local. */
export function bindAggregateApiReads(
  dependencies: IAggregateApiDependencies,
  read: IAggregateApiRead,
) {
  return mapValues(
    dependencies,
    (release, alias) => (aggregateId: string) =>
      mapValues(
        release.api,
        (_method, method) => (input: unknown) =>
          Effect.suspend(() =>
            read(alias, release, aggregateId, method, input),
          ),
      ),
  );
}
