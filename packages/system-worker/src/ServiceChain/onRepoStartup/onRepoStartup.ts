import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { applyServiceMembership } from '../enrollServiceReleases/enrollServiceReleases.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';

/** Only the self-hosted Worker determines membership from its static declaration. */
export const onRepoStartup = Effect.fn('ServiceChain.onRepoStartup')(
  function* (props: {
    db: IDb;
    key: { systemId: string; serviceName: string };
    hosted: boolean;
    recoveryRegistry: IRecoveryRegistry;
  }) {
    const { key, recoveryRegistry, db, hosted } = props;
    db.insert(serviceChainDbConfig.schema.finalizedPosition)
      .values({ singleton: 1, lastIndex: 0, compactedThroughIndex: 0 })
      .onConflictDoNothing()
      .run();
    if (hosted) return;
    const spec = yield* getSystemSpec(key.systemId);
    const releases = Object.values(
      spec.services[key.serviceName]?.releases ?? {},
    );
    yield* Effect.try({
      try: () => db.transaction(tx => applyServiceMembership(tx, releases)),
      catch: error =>
        ensureZerospinError({
          code: 'service-replay-enrollment-failed',
          error,
        }),
    }).pipe(recoveryRegistry.commitWithRecovery);
  },
);
