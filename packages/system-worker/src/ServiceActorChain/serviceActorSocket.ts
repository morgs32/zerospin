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
import type { ISocketOptions } from '../actorSocket/types.js';
import { getServiceActorVersionRepo } from '../ownerOperations/releaseRepoNamespaces.js';
import {
  toServiceActorRow,
  type IServiceActorVersionKey,
} from '../ServiceActorVersionArchive/serviceActorArchive.js';
import { getServiceChain } from '../ServiceChain/getServiceChain.js';
import { verifyServiceNode } from '../ServiceChain/verifyServiceNode.js';
import type { IServiceExposedPublication } from '../serviceProjection/serviceProjectionDbConfig.js';
import { requireServiceAccess } from '../ServiceVersionRepo/requireServiceAccess.js';
import { sessionFailureCode } from '../sessionFailure.js';

import type { IServiceActorKey } from './serviceActorChainName.js';

type IServiceSocketOptions = ISocketOptions<
  IServiceActorVersionKey,
  IServiceExposedPublication,
  typeof ServiceNodePushSchema.Type
>;
const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(ServiceSocketClientMessageSchema),
);

export function serviceActorSocket(
  key: IServiceActorKey,
  options: Pick<
    IServiceSocketOptions,
    'db' | 'history' | 'alarms' | 'getConnection' | 'getConnections'
  >,
) {
  return makeActorSocket<
    IServiceActorVersionKey,
    IServiceExposedPublication,
    typeof ServiceNodePushSchema.Type
  >({
    ...options,
    indexField: 'serviceIndex',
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
        !isEqual(key.identity, claims.identity)
      )
        return null;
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
      requireServiceAccess({ ...sourceKey, claims }),
    status: Effect.fn('ServiceActorChain.status')(function* (
      sourceKey: IServiceActorVersionKey,
    ) {
      const repo = yield* getServiceActorVersionRepo({ key: sourceKey });
      return yield* Effect.promise(() => repo.getInitializationStatus()).pipe(
        Effect.flatMap(readRpcEnvelope),
      );
    }),
    register: (sourceKey, state) =>
      verifyServiceNode({ ...sourceKey, ...state }).pipe(
        Effect.map(
          registered => registered || env.ZEROSPIN_LOCAL_DEVELOPMENT !== 'true',
        ),
      ),
    decode(message) {
      const decoded = decode(message, { onExcessProperty: 'error' });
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
        if (
          command.kind !== 'actor' ||
          command.nodeId !== state.nodeId ||
          command.actorName !== key.actorName ||
          command.actorVersion !== sourceKey.actorVersion ||
          command.sessionName !== state.sessionName ||
          !isEqual(command.claims.identity, key.identity) ||
          command.serviceName !== key.serviceName ||
          command.serviceVersion !== sourceKey.serviceVersion ||
          !Object.hasOwn(lock.contractVersions, command.commandName) ||
          lock.contractVersions[command.commandName] !== command.contractVersion
        ) {
          return yield* makeZerospinError(
            'service-command-capability-mismatch',
          );
        }
        const chain = yield* getServiceChain({ key });
        const acknowledgements = yield* Effect.promise(() =>
          chain.admitFromServiceNode({
            commands: [{ ...command, claims: state.claims }],
          }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        const [admission] = acknowledgements;
        if (acknowledgements.length !== 1 || admission === undefined)
          return yield* makeZerospinError('node-admission-reply-mismatch');
        return admission;
      }).pipe(
        encodeRpcOutcome,
        Effect.flatMap((result): Effect.Effect<unknown, unknown> => {
          const { pushIndex } = command;
          if (result._tag === 'Success')
            return Effect.succeed({
              type: 'serviceCommandAdmission',
              pushIndex,
              admission: result.success,
            });
          if (isActorSocketAccessReason(sessionFailureCode(result.failure)))
            return Effect.fail(result.failure);
          return Effect.succeed({
            type: 'serviceCommandAdmissionFailed',
            pushIndex,
            failure: result.failure,
          });
        }),
      ),
  });
}
