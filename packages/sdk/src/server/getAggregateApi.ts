import '@zerospin/server-only';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import type { IZerospinOutcome } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

type IAggregateQueryApi<R extends IAnyAggregateRelease> = {
  queries: {
    [K in keyof R['queries']]: (
      input: R['queries'][K]['input']['Encoded'],
    ) => Promise<
      IZerospinOutcome<
        Effect.Success<ReturnType<R['queries'][K]['execute']>>,
        Effect.Error<ReturnType<R['queries'][K]['execute']>>
      >
    >;
  };
};

export function getAggregateApi<R extends IAnyAggregateRelease>(
  release: R,
  aggregateId: string,
): Promise<IAggregateQueryApi<R>>;
export async function getAggregateApi(
  release: IAnyAggregateRelease,
  aggregateId: string,
) {
  const { getInstanceSystemId } =
    await import('@zerospin/system-worker/workerConfiguration/getInstanceSystemId');
  const { getAggregateVersionRepo } =
    await import('@zerospin/system-worker/AggregateVersionRepo/getAggregateVersionRepo');
  const repo = await Effect.runPromise(
    getAggregateVersionRepo({
      key: {
        systemId: getInstanceSystemId(),
        aggregateName: release.name,
        aggregateVersion: release.version,
        aggregateId,
      },
    }),
  );
  return {
    queries: mapValues(
      release.queries,
      (_query, name) => (input: unknown) => repo.executeNamedQuery(name, input),
    ),
  };
}
