import type { ServiceNodePushSchema } from '@zerospin/core/contracts/CommandSchema';
import { isActorSocketAccessReason } from '@zerospin/core/Node/ActorSocketReadinessSchema';
import { ServiceSocketClientMessageSchema } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { makeActorSocket } from '../actorSocket/makeActorSocket.js';
import type { ILive, ILock, ISocketOptions } from '../actorSocket/types.js';
import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';
import { getServiceActorVersionRepo } from '../ownerOperations/releaseRepoNamespaces.js';
import { matchesProjection } from '../projection/actorProjection.js';
import {
  toServiceActorRow,
  type IServiceActorVersionKey,
} from '../ServiceActorExposedArchive/serviceActorArchive.js';
import { getServiceChain } from '../ServiceChain/getServiceChain.js';
import { verifyServiceNode } from '../ServiceChain/verifyServiceNode.js';
import type { IServiceExposedPublication } from '../serviceProjection/serviceProjectionDbConfig.js';
import { requireServiceAccess } from '../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailureCode } from '../sessionFailure.js';
import { readExecutingSystemSpec } from '../workerConfiguration/workerConfiguration.js';

import type { IServiceActorKey } from './serviceActorChainName.js';
import { serviceSessionDemand } from './serviceSessionDemand.js';

type IServiceSocketOptions = ISocketOptions<
  IServiceActorVersionKey,
  IServiceExposedPublication,
  typeof ServiceNodePushSchema.Type
>;
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServiceSocketClientMessageSchema),
  { onExcessProperty: 'error' },
);

// A hibernating socket can outlive the release that authorized its lock.
const requireActiveActor = Effect.fn('ServiceActorChain.requireActiveActor')(
  function* (key: IServiceActorVersionKey) {
    const service = readExecutingSystemSpec().services[key.serviceName];
    if (
      service?.releases[key.serviceVersion]?.actors[key.actorName] !==
      key.actorVersion
    ) {
      return yield* makeZerospinError('session-access-revoked');
    }
  },
);

export function serviceActorSocket<R>(
  key: IServiceActorKey,
  options: Pick<
    IServiceSocketOptions,
    'db' | 'history' | 'getConnection' | 'getConnections'
  > & {
    storage: Pick<DurableObjectStorage, 'kv' | 'transactionSync'>;
    alarms: IRepoAlarms<R>;
  },
) {
  const demand = serviceSessionDemand(options);
  return makeActorSocket<
    IServiceActorVersionKey,
    IServiceExposedPublication,
    typeof ServiceNodePushSchema.Type
  >({
    ...options,
    indexField: 'serviceIndex',
    deliverOriginalHistory: false,
    toRow: toServiceActorRow,
    admit(ticket) {
      if (ticket.kind !== 'serviceActor') return null;
      const {
        serviceSessionLock: lock,
        serviceName,
        serviceVersion,
        claims,
        nodeId,
      } = ticket;
      if (
        serviceName !== key.serviceName ||
        lock.serviceName !== key.serviceName ||
        lock.serviceVersion !== serviceVersion ||
        lock.actorName !== key.actorName ||
        !isEqual(key.identity, claims.identity) ||
        !matchesProjection(ticket.projection, key.identity)
      ) {
        return null;
      }
      return {
        admission: {
          ownerVersion: serviceVersion,
          actorVersion: lock.actorVersion,
          sessionName: lock.sessionName,
          issuedNodeId: nodeId,
          claims,
        },
        lock: {
          contractVersions: mapValues(
            lock.contracts,
            contract => contract.version,
          ),
          modelNames: Object.keys(lock.models),
        },
      };
    },
    sourceKey: ({ ownerVersion, actorVersion }) => ({
      ...key,
      serviceVersion: ownerVersion,
      actorVersion,
    }),
    authorize: (sourceKey, { claims }) =>
      requireActiveActor(sourceKey).pipe(
        Effect.andThen(() => requireServiceAccess({ ...sourceKey, claims })),
      ),
    beforeStatus: (sourceKey, state, socket) =>
      Effect.gen(function* () {
        const service =
          readExecutingSystemSpec().services[sourceKey.serviceName];
        const actor =
          service?.actorVersions[sourceKey.actorName]?.[sourceKey.actorVersion];
        if (!actor?.membership) return;
        yield* requireActiveActor(sourceKey);
        yield* requireServiceAccess({ ...sourceKey, claims: state.claims });
        yield* demand.connect(socket, state, sourceKey);
      }),
    onClose: demand.wake,
    status: Effect.fn('ServiceActorChain.status')(function* (
      sourceKey: IServiceActorVersionKey,
    ) {
      yield* requireActiveActor(sourceKey);
      const repo = yield* getServiceActorVersionRepo({ key: sourceKey });
      return yield* Effect.promise(() => repo.getInitializationStatus()).pipe(
        Effect.flatMap(readRpcEnvelope),
      );
    }),
    register: (sourceKey, state) =>
      requireActiveActor(sourceKey).pipe(
        Effect.andThen(() => verifyServiceNode({ ...sourceKey, ...state })),
        Effect.map(
          registered => registered || env.ZEROSPIN_LOCAL_DEVELOPMENT !== 'true',
        ),
      ),
    decode(message) {
      const decoded = decode(message);
      if (decoded._tag === 'None') return null;
      const frame = decoded.value;
      switch (frame.type) {
        case 'resume':
          return { ...frame, ownerIndex: frame.serviceIndex };
        case 'pushServiceCommand':
          return {
            type: 'push',
            command: frame.command,
            pushIndex: frame.command.pushIndex,
          };
        default:
          return frame;
      }
    },
    push: (sourceKey, state, lock, command) =>
      Effect.gen(function* () {
        yield* requireActiveActor(sourceKey);
        const result = yield* encodeRpcOutcome(
          admitPush({ sourceKey, state, lock, command }),
        );
        const { pushIndex } = command;
        if (result._tag === 'Success') {
          return {
            type: 'serviceCommandAdmission',
            pushIndex,
            admission: result.success,
          };
        }
        const code = sessionFailureCode(result.failure);
        if (isActorSocketAccessReason(code)) {
          return yield* makeZerospinError(code);
        }
        return {
          type: 'serviceCommandAdmissionFailed',
          pushIndex,
          failure: result.failure,
        };
      }),
  });
}

const admitPush = Effect.fn('ServiceActorChain.admitPush')(function* ({
  sourceKey,
  state,
  lock,
  command,
}: {
  sourceKey: IServiceActorVersionKey;
  state: ILive;
  lock: ILock;
  command: typeof ServiceNodePushSchema.Type;
}) {
  if (
    command.nodeId !== state.nodeId ||
    command.actorName !== sourceKey.actorName ||
    command.actorVersion !== sourceKey.actorVersion ||
    command.sessionName !== state.sessionName ||
    !isEqual(command.claims.identity, sourceKey.identity) ||
    command.serviceName !== sourceKey.serviceName ||
    command.serviceVersion !== sourceKey.serviceVersion ||
    !Object.hasOwn(lock.contractVersions, command.commandName) ||
    lock.contractVersions[command.commandName] !== command.contractVersion
  ) {
    return yield* makeZerospinError('service-command-capability-mismatch');
  }
  const chain = yield* getServiceChain({ key: sourceKey });
  const acknowledgements = yield* Effect.promise(() =>
    chain.admitFromServiceNode({
      commands: [{ ...command, claims: state.claims }],
    }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  const [admission] = acknowledgements;
  if (acknowledgements.length !== 1 || admission === undefined) {
    return yield* makeZerospinError('node-admission-reply-mismatch');
  }
  return admission;
});
