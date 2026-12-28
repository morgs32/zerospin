import type { ISystemId } from '@zerospin/core/system/types';
import type { IServiceQuery } from '@zerospin/core/systemApi/ServiceQuerySchema';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

import { requireExecutableQueryRelease } from '../getSystemSpec/getSystemSpec.js';
import { ServiceVersionRepos } from '../repoServices/ServiceVersionRepos.js';

/** Resolve the exact service release in the authenticated system before dispatch. */
export const executeServiceQuery = makeFn('SystemWorker.executeServiceQuery')(
  function* (props: IServiceQuery & { systemId: ISystemId }) {
    const {
      systemId,
      serviceName,
      serviceVersion,
      modelName,
      mode,
      config,
      models,
    } = props;
    yield* requireExecutableQueryRelease({
      release: { serviceName, serviceVersion },
    });
    const key = { systemId, serviceName, serviceVersion };
    const query = { modelName, mode, config, models };
    const repo = yield* (yield* ServiceVersionRepos).getRepo({ key });
    return yield* Effect.promise(() => repo.executeServiceQuery(query)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
  },
);
