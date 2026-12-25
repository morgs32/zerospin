import type { IDb } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';

import { getEmittingSystemSpec } from '../../ownerOperations/getEmittingSystemSpec.js';
import type { aggregateChainName } from '../aggregateChainName.js';
import {
  registerAggregateNodeTx,
  type IAggregateNodeRegistration,
} from '../registerAggregateNodeTx.js';
import { requireRegisteredSessionAccess } from '../requireSessionAccess.js';

/** Bind a Node only after checking the release and current Actor access. */
export const registerNode = Effect.fn('AggregateChain.registerNode')(
  function* (props: {
    db: IDb;
    key: typeof aggregateChainName.keyCodec.Type;
    registration: IAggregateNodeRegistration;
  }) {
    const { db, key, registration } = props;
    const { aggregateName } = key;
    const { aggregateVersion } = registration;
    const spec = yield* getEmittingSystemSpec({
      aggregateName,
      aggregateVersion,
    });
    yield* requireRegisteredSessionAccess({
      session: { ...key, ...registration },
      spec,
    });
    return yield* registerAggregateNodeTx(db, registration);
  },
);
