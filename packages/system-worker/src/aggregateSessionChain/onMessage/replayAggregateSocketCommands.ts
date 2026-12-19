import type {
  IAggregateSocketClientMessage,
  IAggregateSocketServerMessage,
} from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';
import type { Connection } from 'partyserver';

import type { AggregateActorHistory } from '../../AggregateActorVersionChain/AggregateActorHistory.js';
import {
  registerSessionNode,
  requireSessionGrant,
} from '../../AggregateChain/sessionAccess.js';
import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';
import type { IAggregateConnectionCapabilities } from '../connectionCapabilities.js';
import type { IAggregateSessionConnectionState } from '../connectionState.js';
import { disposeConnection } from '../disposeConnection.js';
import { readNodeBrowserCommandPage } from '../getBrowserCommands/getBrowserCommands.js';
import { validateNodeReplayPrefix } from '../getBrowserCommands/validateNodeReplay.js';
import { readAggregateConnectionCapabilities } from '../readAggregateConnectionCapabilities.js';

/*
 * Resume the Node's public and private Aggregate cursors. Replay owns the
 * socket until it can join live broadcast without missing a publication.
 *
 * 1. Check the Node binding and retained checkpoint.
 * 2. Prove private progress for this session.
 * 3. Replay through one captured head at a time.
 * 4. Recheck the grant and switch to live delivery.
 */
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

  // 1 — Resume cannot register a new protected producer or repair a stale snapshot.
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
  if (
    env.ZEROSPIN_LOCAL_DEVELOPMENT === 'true' ||
    admission.grantId !== undefined
  ) {
    const registered = yield* registerSessionNode({
      session: { ...key, ...admission },
      node: {
        nodeId: resume.nodeId,
        aggregateIndex: resume.aggregateIndex,
        create: false,
      },
    });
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
  // An Archive read may resume after this connection was disposed or replaced.
  const isReplaying = () =>
    connection.readyState === 1 && isEqual(connection.state, replaying);
  if (!isReplaying()) return;
  const checkpoint = checkpointAtResume?.dispositionChainHash;
  const current = history.readHead();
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
  const retainsCapabilities = () =>
    Effect.runSync(
      readAggregateConnectionCapabilities({
        db,
        key,
        connectionId: connection.id,
        admission: connection.state,
      }).pipe(Effect.provideService(System, system)),
    ) !== null;
  if (!retainsCapabilities()) {
    stateRequired({
      type: 'state-required',
      reason: 'connection-state-invalid',
    });
    return;
  }
  const active = () => isReplaying() && retainsCapabilities();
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

  // 2 — Public progress may already include a command whose private result is missing.
  yield* validateNodeReplayPrefix({
    db,
    key,
    history,
    nodeId: resume.nodeId,
    afterAggregateIndex: aggregateIndex,
    afterPushIndex: outcomeIndex,
    throughAggregateIndex: history.readHead().aggregateIndex,
    definition,
  });

  // 3 — Use a fixed bound for both cursors, then repeat if a new tail appeared.
  for (;;) {
    if (!active()) return;
    const boundary = history.readHead();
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
      yield* requireSessionGrant(grant);
      if (!active()) return;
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

    // 4 — Even an empty replay must check access before joining live delivery.
    yield* requireSessionGrant(grant);
    // No Archive RPC can interleave the final head check, completion frame and live marker.
    const live = yield* Effect.sync(() => {
      if (!active()) return true;
      if (!isEqual(history.readHead(), boundary)) return false;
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
