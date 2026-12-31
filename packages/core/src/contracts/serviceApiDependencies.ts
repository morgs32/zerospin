import type { IAnyError, IResult } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import type { IAnyServiceRelease } from '../service/types.ts';

export type IServiceApiDependencies = Readonly<
  Record<
    string,
    {
      readonly release: IAnyServiceRelease;
      readonly methods: readonly string[];
    }
  >
>;

export type ICheckedServiceApiMethods<D extends IServiceApiDependencies> = {
  [K in keyof D]: {
    methods: readonly (keyof D[K]['release']['api'] & string)[];
  };
};

export type ISelectedServiceApis<D extends IServiceApiDependencies> = {
  readonly [K in keyof D]: {
    readonly [M in D[K]['methods'][number] & keyof D[K]['release']['api']]: (
      input: D[K]['release']['api'][M]['input']['Encoded'],
    ) => Effect.Effect<
      IResult<
        Effect.Success<ReturnType<D[K]['release']['api'][M]['execute']>>,
        Effect.Error<ReturnType<D[K]['release']['api'][M]['execute']>>
      >,
      IAnyError
    >;
  };
};

export interface IServiceApiRead {
  (
    alias: string,
    release: IServiceApiDependencies[string]['release'],
    method: string,
    input: unknown,
  ): Effect.Effect<IResult, IAnyError>;
}

export function bindServiceApiReads(
  dependencies: IServiceApiDependencies,
  read: IServiceApiRead,
) {
  return mapValues(dependencies, ({ release, methods }, alias) =>
    Object.fromEntries(
      methods.map(method => [
        method,
        (input: unknown) => read(alias, release, method, input),
      ]),
    ),
  );
}
