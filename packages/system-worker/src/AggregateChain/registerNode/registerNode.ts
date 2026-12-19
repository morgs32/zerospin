import type { IDb } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getEmittingSystemSpec } from '../../ownerOperations/getEmittingSystemSpec.js';
import type { aggregateChainName } from '../aggregateChainName.js';
import { matchesActorSessionAccess } from '../applySessionAccessTx.js';
import { getSessionGrant } from '../getSessionGrant/getSessionGrant.js';
import {
  registerAggregateNodeTx,
  type IAggregateNodeRegistration,
} from '../registerAggregateNodeTx.js';

/** Bind a Node only after checking the release, current grant and snapshot floor. */
export const registerNode = Effect.fn('AggregateChain.registerNode')(
  function* (props: {
    db: IDb;
    key: typeof aggregateChainName.keyCodec.Type;
    registration: IAggregateNodeRegistration;
  }) {
    const { db, key, registration } = props;
    const { aggregateName } = key;
    const { aggregateVersion, actorName, actorVersion, grantId } = registration;
    const spec = yield* getEmittingSystemSpec({
      aggregateName,
      aggregateVersion,
    });
    if (
      spec.aggregates[aggregateName]?.releases[aggregateVersion]?.actors[
        actorName
      ] !== actorVersion
    ) {
      return yield* makeZerospinError('node-admission-identity-mismatch');
    }
    if (
      !matchesActorSessionAccess(spec, aggregateName, registration, grantId)
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
    if (grantId !== undefined) {
      const { userId } = registration.claims;
      if (typeof userId !== 'string' || !userId) {
        return yield* makeZerospinError('session-access-revoked');
      }
      const grant = yield* getSessionGrant({
        db,
        key,
        request: { actorName, userId, aggregateVersion, grantId },
      });
      // Only a snapshot can establish a protected producer. Resume can
      // verify its cursor but cannot create a binding for an old Node.
      const { aggregateIndex, create } = registration;
      if (
        aggregateIndex === undefined ? create : aggregateIndex < grant.startedAt
      ) {
        return yield* makeZerospinError('session-grant-snapshot-required');
      }
    }
    return yield* registerAggregateNodeTx(db, registration);
  },
);
