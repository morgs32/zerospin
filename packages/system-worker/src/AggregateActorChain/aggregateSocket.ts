import { AggregateLegacySocketClientMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import type { AggregateNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { isActorSocketAccessReason } from '@zerospin/core/Node/ActorSocketReadinessSchema';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import type { ISocketOptions } from '../actorSocket/types.js';
import {
  toAggregateActorRow,
  type IAggregateActorVersionKey,
} from '../AggregateActorExposedArchive/aggregateActorArchive.js';
import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';
import {
  registerSessionNode,
  requireSessionAccess,
} from '../AggregateChain/requireSessionAccess.js';
import type { IAggregateExposedPublication } from '../aggregateProjection/aggregateExposedPublication.js';
import { admitPush } from '../AggregateSessionApi/admitPush.js';
import { getAggregateActorVersionRepo } from '../ownerOperations/releaseRepoNamespaces.js';
import { matchesProjection } from '../projection/actorProjection.js';
import { AggregateChains } from '../repoServices/AggregateChains.js';
import { sessionFailureCode } from '../sessionFailure.js';
import { readExecutingSystemSpec } from '../workerConfiguration/workerConfiguration.js';

import type { IAggregateActorKey } from './aggregateActorChainName.js';

type IPush = typeof AggregateNodePushSchema.Type;
type IOptions = ISocketOptions<
  IAggregateActorVersionKey,
  IAggregateExposedPublication,
  IPush
>;

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(AggregateLegacySocketClientMessageSchema),
  { onExcessProperty: 'error' },
);

// A retained socket can outlive its release. Only the serving catalog can
// authorize a new call to the exact Actor and Aggregate version pair.
const requireActiveActor = Effect.fn('AggregateActorChain.requireActiveActor')(
  function* (key: IAggregateActorVersionKey) {
    const aggregate = readExecutingSystemSpec().aggregates[key.aggregateName];
    if (
      aggregate?.releases[key.aggregateVersion]?.actors[key.actorName] !==
      key.actorVersion
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
  },
);

export function aggregateSocket(
  key: IAggregateActorKey,
): Omit<
  IOptions,
  'db' | 'history' | 'getConnection' | 'getConnections' | 'alarms' | 'recovery'
> {
  return {
    indexField: 'aggregateIndex',
    toRow: toAggregateActorRow,
    sourceKey: state => ({
      ...key,
      aggregateVersion: state.ownerVersion,
      actorVersion: state.actorVersion,
    }),
    admit(ticket) {
      if (ticket.kind !== 'aggregateActor') return null;
      const { claims, aggregateSessionLock: lock, aggregateVersion } = ticket;
      if (
        ticket.aggregateId !== key.aggregateId ||
        claims.aggregateId !== key.aggregateId ||
        ticket.aggregateName !== key.aggregateName ||
        lock.aggregateName !== key.aggregateName ||
        lock.aggregateVersion !== aggregateVersion ||
        lock.origin.actorName !== key.actorName ||
        !isEqual(key.identity, claims.identity) ||
        !matchesProjection(claims.projection, key.identity)
      ) {
        return null;
      }
      return {
        admission: {
          ownerVersion: aggregateVersion,
          actorVersion: lock.origin.actorVersion,
          sessionName: lock.sessionName,
          issuedNodeId: ticket.nodeId,
          claims,
        },
        lock: {
          modelNames: Object.keys(lock.models),
          contractVersions: mapValues(
            lock.contracts,
            contract => contract.version,
          ),
        },
      };
    },
    hasMembershipProjection: sourceKey =>
      readExecutingSystemSpec().aggregates[sourceKey.aggregateName]
        ?.actorVersions[sourceKey.actorName]?.[sourceKey.actorVersion]
        ?.membership !== undefined,
    setSessionDemand: (sourceKey, connectionId, wanted) =>
      Effect.gen(function* () {
        if (wanted) yield* requireActiveActor(sourceKey);
        const repo = yield* getAggregateActorVersionRepo({ key: sourceKey });
        yield* Effect.promise(() =>
          repo.setSessionDemand(connectionId, wanted),
        ).pipe(Effect.flatMap(readRpcEnvelope));
      }),
    status: sourceKey =>
      Effect.gen(function* () {
        yield* requireActiveActor(sourceKey);
        const repo = yield* getAggregateActorVersionRepo({ key: sourceKey });
        return yield* Effect.promise(() => repo.getInitializationStatus()).pipe(
          Effect.flatMap(readRpcEnvelope),
        );
      }),
    authorize: (sourceKey, state) =>
      requireActiveActor(sourceKey).pipe(
        Effect.andThen(
          requireSessionAccess({ ...sourceKey, claims: state.claims }),
        ),
      ),
    register: (sourceKey, state) =>
      requireActiveActor(sourceKey).pipe(
        Effect.andThen(
          registerSessionNode({
            session: {
              ...sourceKey,
              sessionName: state.sessionName,
              claims: state.claims,
            },
            node: { nodeId: state.nodeId, create: false },
          }),
        ),
        Effect.provideService(AggregateChains, { getRepo: getAggregateChain }),
      ),
    decode(message) {
      const decoded = decode(message);
      if (decoded._tag === 'None') return null;
      const request = decoded.value;
      if (request.type === 'resume') {
        return { ...request, ownerIndex: request.aggregateIndex };
      }
      if (request.type === 'pushAggregateCommand') {
        return {
          type: 'push',
          command: request.command,
          pushIndex: request.command.pushIndex,
        };
      }
      return request;
    },
    push: (sourceKey, state, lock, command) =>
      Effect.gen(function* () {
        yield* requireActiveActor(sourceKey);
        const result = yield* encodeRpcOutcome(
          admitPush({ key: sourceKey, state, lock, command }),
        );
        const { pushIndex } = command;
        if (result._tag === 'Success') {
          return {
            type: 'aggregateCommandAdmission',
            pushIndex,
            admission: result.success,
          };
        }
        const code = sessionFailureCode(result.failure);
        if (isActorSocketAccessReason(code)) {
          return yield* makeZerospinError(code);
        }
        return {
          type: 'aggregateCommandAdmissionFailed',
          pushIndex,
          failure: result.failure,
        };
      }),
  };
}
