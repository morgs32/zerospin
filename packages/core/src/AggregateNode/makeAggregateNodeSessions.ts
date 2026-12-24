import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { makeNodeSqlGate } from '../Node/makeNodeSqlGate.ts';
import { makeNodeSubscriptions } from '../Node/makeNodeSubscriptions.ts';
import type { INodeRetention } from '../Node/NodeCommandCoverage.ts';
import type { IAggregateNodeStream, INodePublication } from '../Node/types.ts';

import { acceptAggregateOriginalTx } from './acceptAggregateOriginalTx.ts';
import type { IAggregateNodeSnapshot } from './AggregateNode.ts';
import { AggregateNodeCommandSchema } from './AggregateNodeCommandSchema.ts';
import type { AggregateNodeStorage } from './AggregateNodeStorage.ts';
import type { IAggregateNodeCommand } from './types.ts';

/** Keep subscriptions and incoming Session work fenced to the same producer during reset and close. */
export function makeAggregateNodeSessions(props: {
  gate: ReturnType<typeof makeNodeSqlGate>;
  storage: AggregateNodeStorage;
  capture(
    requests: readonly IAggregateNodeCommand[],
  ): Promise<IAggregateNodeSnapshot>;
  closeReads(): void;
  blockedWork(): boolean;
  standalone?: NonNullable<
    Parameters<typeof acceptAggregateOriginalTx>[0]['standalone']
  >;
}) {
  const { gate, storage, capture, closeReads, blockedWork, standalone } = props;
  const subscriptions = makeNodeSubscriptions<IAggregateNodeStream>({
    gate,
    capture: requests => gate.transaction(() => capture(requests)),
  });
  let closing: Promise<void> | undefined;
  let resetInProgress = false;
  let mutationGeneration = 0;
  function suspend() {
    if (!resetInProgress) mutationGeneration++;
    resetInProgress = true;
    subscriptions.suspend();
  }
  function resume() {
    resetInProgress = false;
    subscriptions.resume();
  }

  // Check on entry and again inside the SQL transaction. A queued mutation
  // can otherwise cross a complete replacement while waiting for the gate.
  function guardMutation() {
    if (resetInProgress) throw makeZerospinError('node-staging-blocked');
    const generation = mutationGeneration;
    return () => {
      if (resetInProgress || generation !== mutationGeneration) {
        throw makeZerospinError('outbox-source-replaced');
      }
    };
  }

  async function retain(
    input: IAggregateNodeCommand,
    expectedNodeId: string | undefined,
    assertCurrent: () => void,
    currentProgress: () =>
      | Pick<IAggregateNodeSnapshot, 'metadata' | 'nodeIndex'>
      | undefined,
    publish: (
      evidence: INodePublication<IAggregateNodeStream>['evidence'][number],
      appended: boolean,
    ) => void | Promise<void>,
  ): Promise<INodeRetention> {
    const check = guardMutation();
    const command = Schema.decodeUnknownEffect(
      Schema.toType(AggregateNodeCommandSchema),
    )(input, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'node-command-invalid',
        prefix: 'Invalid AggregateNode original',
      }),
      Effect.runSync,
    );

    return gate.run(async () => {
      const retained = await gate.transaction(async () => {
        assertCurrent();
        check();
        return acceptAggregateOriginalTx({
          nodeTables: storage.nodeTables,
          db: storage.db,
          definition: storage.definition,
          command,
          release: storage.sessionDefinition.contracts[command.commandName],
          blockedWork,
          expectedNodeId,
          standalone,
        });
      });
      const { original, appended } = retained;
      if (appended) subscriptions.trackOriginal(command);
      const progress = currentProgress();
      if (progress) {
        // A retry can be the first time a tab learns its allocation or resolution.
        const resolution = appended
          ? null
          : await storage.readResolution(
              original,
              progress.metadata,
              progress.nodeIndex,
            );
        await publish({ original, resolution }, appended);
      }
      const { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex } =
        original;
      return { sessionId, sessionIndex, nodeId, nodeIndex, pushIndex };
    });
  }

  /** Fence synchronously, cancel remote waits, then join admitted SQL before storage closes. */
  function close(): Promise<void> {
    if (closing !== undefined) return closing;
    gate.preventNewWork();
    subscriptions.cancel();
    closing = (async () => {
      try {
        await subscriptions.drainLocalTasks();
      } finally {
        try {
          await gate.drain();
        } finally {
          closeReads();
        }
      }
    })();
    return closing;
  }

  /** Peer reset acknowledgements run outside the Node SQL gate. */
  async function prepareReset(
    signal?: AbortSignal,
    preservePending = false,
  ): Promise<(publishReplacement?: boolean) => Promise<void>> {
    gate.assertOpen();
    if (!resetInProgress) mutationGeneration += 1;
    resetInProgress = true;
    let release: () => void;
    try {
      release = await subscriptions.prepareReset(signal, preservePending);
    } catch (error) {
      resetInProgress = false;
      throw error;
    }
    let finished = false;
    return async (publishReplacement = false) => {
      if (finished) return;
      finished = true;
      try {
        if (publishReplacement) {
          if (signal?.aborted) throw makeZerospinError('node-tab-detached');
          await gate.run(() => gate.transaction(() => capture([])));
          if (signal?.aborted) throw makeZerospinError('node-tab-detached');
        }
      } finally {
        resetInProgress = false;
        release();
      }
    };
  }

  return {
    ...subscriptions,
    guardMutation,
    retain,
    prepareReset,
    suspend,
    resume,
    close,
  };
}
