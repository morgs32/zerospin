import type {
  IAggregateSocketClientMessage,
  IAggregateSocketServerMessage,
} from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';
import type { Connection } from 'partyserver';

import type { AggregateActorHistory } from '../../AggregateActorVersionChain/AggregateActorHistory.js';
import {
  readSessionCutoff,
  requireSessionGrant,
} from '../../AggregateChain/sessionAccess.js';
import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';
import { AggregateChains } from '../../repoServices/AggregateChains.js';
import type { IAggregateConnectionCapabilities } from '../connectionCapabilities.js';
import type { IAggregateSessionConnectionState } from '../connectionState.js';
import { disposeConnection } from '../disposeConnection.js';
import { readNodeBrowserCommandPage } from '../getBrowserCommands/getBrowserCommands.js';
import { validateNodeReplayPrefix } from '../getBrowserCommands/validateNodeReplay.js';
import { readAggregateConnectionCapabilities } from '../readAggregateConnectionCapabilities.js';

/** Replay immutable fixed segments asynchronously, then join live delivery in one synchronous turn. */
export const replayAggregateSocketCommands = makeFn(
  'AggregateSessionChain.replayAggregateSocketCommands',
)(function* (props: {
  connection: Connection<IAggregateSessionConnectionState>;
  admission: Extract<
    IAggregateSessionConnectionState,
    { phase: 'awaiting-resume' }
  >;
  capabilities: IAggregateConnectionCapabilities;
  resume: Extract<IAggregateSocketClientMessage, { type: 'resume' }>;
  history: AggregateActorHistory;
  db: IDb;
  key: Extract<IAggregateProjectionKey, { actorName: string }>;
}) {
  const { connection, admission, capabilities, resume, history, db, key } =
    props;
  const system = yield* System;
  const stateRequired = (
    failure: Extract<IAggregateSocketServerMessage, { type: 'state-required' }>,
  ) => {
    try {
      connection.send(JSON.stringify(failure));
    } finally {
      disposeConnection({
        db,
        key,
        connection,
        code: 4003,
        reason: 'state-required',
      });
    }
  };
  const currentCheckpoint = () => history.readHead();
  if (
    admission.issuedNodeId !== null &&
    admission.issuedNodeId !== resume.nodeId
  ) {
    stateRequired({ type: 'state-required', reason: 'node-identity-mismatch' });
    return;
  }
  const grant = {
    ...key,
    claims: admission.claims,
    grantId: admission.grantId,
  };
  yield* requireSessionGrant({
    ...grant,
    afterAggregateIndex: resume.aggregateIndex,
  });
  const local = env.ZEROSPIN_LOCAL_DEVELOPMENT === 'true';
  if (local || admission.grantId !== undefined) {
    const chains = yield* AggregateChains;
    const chain = yield* chains.getRepo({
      key: {
        systemId: key.systemId,
        aggregateId: key.aggregateId,
        aggregateName: key.aggregateName,
      },
    });
    const registered = yield* Effect.promise(() =>
      chain.registerNode({
        nodeId: resume.nodeId,
        ...(admission.grantId === undefined
          ? {}
          : { grantId: admission.grantId }),
        aggregateVersion: admission.aggregateVersion,
        sessionName: admission.sessionName,
        actorName: key.actorName,
        actorVersion: key.actorVersion,
        claims: admission.claims,
        // Development registration also verifies the System history. Production
        // binds the Node to its current grant on first authenticated resume.
        create: !local,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (connection.readyState !== 1 || !isEqual(connection.state, admission)) {
      return;
    }
    if (!registered) {
      stateRequired({
        type: 'state-required',
        reason: 'node-producer-not-registered',
      });
      return;
    }
  }
  const replaying = {
    ...admission,
    phase: 'replaying' as const,
    nodeId: resume.nodeId,
  };
  connection.setState(replaying);
  const checkpointAtResume = yield* history
    .getCheckpoint(resume.aggregateIndex)
    .pipe(
      Effect.catch(error =>
        error.code === 'projection-history-checkpoint-invalid' ||
        error.code === 'projection-history-checkpoint-missing'
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    );
  const checkpoint = checkpointAtResume?.dispositionChainHash;
  const current = currentCheckpoint();
  if (
    checkpoint !== resume.dispositionChainHash ||
    current.aggregateIndex < resume.aggregateIndex
  ) {
    stateRequired({
      type: 'state-required',
      reason: 'checkpoint-conflict',
      requested: {
        aggregateIndex: resume.aggregateIndex,
        dispositionChainHash: resume.dispositionChainHash,
      },
      retainedDispositionChainHash: checkpoint ?? null,
      current,
    });
    return;
  }
  const readCurrentCapabilities = () =>
    Effect.runSync(
      readAggregateConnectionCapabilities({
        db,
        key,
        connectionId: connection.id,
        admission: connection.state,
      }).pipe(Effect.provideService(System, system)),
    );
  // The checkpoint lookup may have awaited an Archive after this connection was disposed.
  if (
    !isEqual(connection.state, replaying) ||
    readCurrentCapabilities() === null
  ) {
    stateRequired({
      type: 'state-required',
      reason: 'connection-state-invalid',
    });
    return;
  }
  const active = () =>
    connection.readyState === 1 &&
    isEqual(connection.state, replaying) &&
    readCurrentCapabilities() !== null;
  let outcomeIndex = resume.outcomeIndex;
  let aggregateIndex = resume.aggregateIndex;
  let dispositionChainHash = resume.dispositionChainHash;
  const definition = {
    name: admission.sessionName,
    modelNames: capabilities.modelNames,
    actorName: key.actorName,
    actorVersion: key.actorVersion,
    claims: admission.claims,
  };
  const readPage = (throughAggregateIndex: number) => {
    const page = {
      db,
      key,
      history,
      afterAggregateIndex: aggregateIndex,
      throughAggregateIndex,
      definition,
    };
    return readNodeBrowserCommandPage({
      ...page,
      nodeId: resume.nodeId,
      afterPushIndex: outcomeIndex,
    });
  };
  yield* validateNodeReplayPrefix({
    db,
    key,
    history,
    nodeId: resume.nodeId,
    afterAggregateIndex: aggregateIndex,
    afterPushIndex: outcomeIndex,
    throughAggregateIndex: currentCheckpoint().aggregateIndex,
    definition,
  });
  for (;;) {
    if (!active()) return;
    const boundary = currentCheckpoint();
    const resolvedThrough = yield* history.getResolvedThrough({
      nodeId: resume.nodeId,
      sessionName: admission.sessionName,
      actorName: key.actorName,
      actorVersion: key.actorVersion,
      claims: admission.claims,
      throughAggregateIndex: boundary.aggregateIndex,
    });
    if (!active()) return;
    while (
      aggregateIndex < boundary.aggregateIndex ||
      outcomeIndex < resolvedThrough
    ) {
      const beforeAggregate = aggregateIndex;
      const beforeOutcome = outcomeIndex;
      const page = yield* readPage(boundary.aggregateIndex);
      // The immutable page may have crossed a removal while an Archive read awaited.
      const cutoff = yield* readSessionCutoff(grant);
      if (!active()) return;
      if (cutoff !== undefined) {
        const commands = page.commands.filter(
          command => command.aggregateIndex < cutoff,
        );
        if (commands.length > 0) {
          connection.send(JSON.stringify({ type: 'commands', commands }));
        }
        disposeConnection({
          db,
          key,
          connection,
          code: 4003,
          reason: 'session-access-revoked',
        });
        return;
      }
      for (const command of page.commands) {
        if (command.aggregateIndex <= aggregateIndex) continue;
        if (command.aggregateIndex !== aggregateIndex + 1) {
          return yield* makeZerospinError('session-replay-gap');
        }
        aggregateIndex = command.aggregateIndex;
        dispositionChainHash = command.dispositionChainHash;
      }
      connection.send(
        JSON.stringify({ type: 'commands', commands: page.commands }),
      );
      outcomeIndex = page.pushThrough;
      if (
        aggregateIndex === beforeAggregate &&
        outcomeIndex === beforeOutcome
      ) {
        return yield* makeZerospinError('session-replay-gap');
      }
      yield* Effect.yieldNow;
    }
    yield* requireSessionGrant(grant);
    // No Archive RPC can interleave the final head check, completion frame and live marker.
    const live = yield* Effect.sync(() => {
      if (!active()) return true;
      const capabilitiesNow = Effect.runSync(
        readAggregateConnectionCapabilities({
          db,
          key,
          connectionId: connection.id,
          admission: connection.state,
        }).pipe(Effect.provideService(System, system)),
      );
      if (capabilitiesNow === null) {
        stateRequired({
          type: 'state-required',
          reason: 'connection-state-invalid',
        });
        return true;
      }
      if (!isEqual(currentCheckpoint(), boundary)) return false;
      if (
        aggregateIndex !== boundary.aggregateIndex ||
        dispositionChainHash !== boundary.dispositionChainHash
      ) {
        throw makeZerospinError('aggregate-replay-checkpoint-invalid');
      }
      connection.send(
        JSON.stringify({
          type: 'replay-complete',
          aggregateIndex,
          dispositionChainHash,
          outcomeIndex,
        }),
      );
      connection.setState({
        ...admission,
        phase: 'live',
        nodeId: resume.nodeId,
        admissionPushIndex: null,
        ...(admission.grantId === undefined
          ? {}
          : { deliveredThrough: aggregateIndex }),
      });
      return true;
    });
    if (live) return;
    yield* Effect.yieldNow;
  }
});
