import type { IDb } from '@zerospin/core/drizzle/types';
import type { IServiceSocketClientMessage } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { encodeRpcOutcome } from '@zerospin/core/utils/encodeRpcOutcome';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';
import type { Connection } from 'partyserver';

import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import { accessClose } from '../authorizeSocket.js';
import type { IServiceConnectionState } from '../connectionState.js';
import { disposeConnection } from '../disposeConnection.js';
import type { IServiceProjectionKey } from '../serviceActorVersionChainName.js';

/*
 * A Service socket forwards one ID-less push at a time. Admission by
 * ServiceChain is independent of the later selected command.
 *
 * 1. Claim the live socket.
 * 2. Check identity and the selected contract before admission.
 * 3. Reply and release only the outstanding claim.
 */
export const admitServiceSocketCommand = Effect.fn(
  'ServiceSession.admitSocketCommand',
)(function* (props: {
  db: IDb;
  connection: Connection<IServiceConnectionState>;
  key: IServiceProjectionKey;
  contractVersions: Readonly<Record<string, number>>;
  command: Extract<
    IServiceSocketClientMessage,
    { type: 'pushServiceCommand' }
  >['command'];
}) {
  const { connection, key, contractVersions, command } = props;

  // 1 — Claim synchronously so another push cannot overlap this one.
  const state = connection.state;
  if (
    state?.phase !== 'live' ||
    state.admissionPushIndex !== null ||
    connection.readyState !== 1
  ) {
    return yield* makeZerospinError('service-command-phase-invalid');
  }
  connection.setState({ ...state, admissionPushIndex: command.pushIndex });
  const ownsClaim = () =>
    connection.readyState === 1 &&
    connection.state?.phase === 'live' &&
    connection.state.admissionPushIndex === command.pushIndex &&
    connection.state.nodeId === state.nodeId;

  // 2 — The Node and verified claims must still describe this connection.
  const result = yield* Effect.gen(function* () {
    const { kind, nodeId, sessionName } = command;
    if (
      kind !== 'actor' ||
      nodeId !== state.nodeId ||
      command.actorName !== key.actorName ||
      command.actorVersion !== key.actorVersion ||
      sessionName !== state.sessionName ||
      !isEqual(command.claims.identity, state.claims.identity) ||
      command.serviceName !== key.serviceName ||
      command.serviceVersion !== key.serviceVersion ||
      !Object.hasOwn(contractVersions, command.commandName) ||
      contractVersions[command.commandName] !== command.contractVersion
    ) {
      return yield* makeZerospinError('service-command-capability-mismatch');
    }
    const chain = yield* getServiceChain({ key });
    const acknowledgements = yield* Effect.promise(() =>
      chain.admitFromServiceNode({
        commands: [{ ...command, claims: state.claims }],
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    const acknowledgement = acknowledgements[0];
    if (acknowledgements.length !== 1 || acknowledgement === undefined) {
      return yield* makeZerospinError('node-admission-reply-mismatch');
    }
    return acknowledgement;
  }).pipe(
    encodeRpcOutcome,

    // 3 — The socket may have closed while ServiceChain handled the push.
    Effect.tap(result =>
      Effect.sync(() => {
        if (!ownsClaim()) {
          return;
        }
        if (result._tag === 'Failure') {
          const close = accessClose(result.failure);
          if (close) {
            disposeConnection({ db: props.db, connection, ...close });
            return;
          }
        }
        connection.send(
          JSON.stringify(
            result._tag === 'Success'
              ? {
                  type: 'serviceCommandAdmission',
                  admission: result.success,
                  pushIndex: command.pushIndex,
                }
              : {
                  type: 'serviceCommandAdmissionFailed',
                  pushIndex: command.pushIndex,
                  failure: result.failure,
                },
          ),
        );
      }),
    ),
    Effect.ensuring(
      Effect.sync(() => {
        if (ownsClaim()) {
          connection.setState({ ...state, admissionPushIndex: null });
        }
      }),
    ),
  );
  return result;
});
