import type { ISystemId } from '@zerospin/core/system/types';
import type { IAggregateQuery } from '@zerospin/core/systemApi/AggregateQuerySchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { requireExecutableQueryRelease } from '../getSystemSpec/getSystemSpec.js';
import { AggregateVersionRepos } from '../repoServices/AggregateVersionRepos.js';

/** Resolve the exact aggregate release in the authenticated system before dispatch. */
export const executeAggregateQuery = makeFn(
  'SystemWorker.executeAggregateQuery',
)(function* (props: IAggregateQuery & { systemId: ISystemId }) {
  const {
    systemId,
    aggregateName,
    aggregateVersion,
    aggregateId,
    modelName,
    mode,
    config,
    models,
  } = props;
  yield* requireExecutableQueryRelease({
    release: { aggregateName, aggregateVersion },
    aggregateId,
  });
  const repos = yield* AggregateVersionRepos;
  const repo = yield* repos.getRepo({
    key: { systemId, aggregateName, aggregateVersion, aggregateId },
  });
  return yield* Effect.promise(() =>
    repo.executeAggregateQuery({ modelName, mode, config, models }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
});
