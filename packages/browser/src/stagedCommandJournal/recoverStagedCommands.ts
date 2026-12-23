import {
  type INodeCommandCoverage,
  type INodeRetention,
} from '@zerospin/core/Node/NodeCommandCoverage';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import { makeOutboxDelivery } from '@zerospin/core/outbox/makeOutboxDelivery';
import { makeZerospinError } from '@zerospin/error';
import * as Cause from 'effect/Cause';
import * as Deferred from 'effect/Deferred';
import * as Effect from 'effect/Effect';

import { awaitConnectionStep } from '../Node/awaitConnectionStep.ts';
import { isBrowserOffline } from '../Node/isBrowserOffline.ts';
import { nodeRpcErrorFor } from '../Node/nodeRpcErrorFor.ts';
import type { IStagedCommandAttachment } from '../outbox/makeSessionCommandHandoff.ts';

import {
  makeRecoveredCommandCoverage,
  type IRecoveryCheckpoint,
} from './makeRecoveredCommandCoverage.ts';
import { makeStagedCommandJournal } from './makeStagedCommandJournal.ts';
import type { ITabJournalSnapshot } from './tabJournal.ts';

type IOriginalCommand = {
  sessionId: string;
  sessionIndex: number;
  commandName: string;
  id: string | null;
  nodeId: string | null;
  nodeIndex: number | null;
  pushIndex: number | null;
};
type IResolution = { commandName: string };

function releaseSubscriber(subscriber: object) {
  if (Symbol.dispose in subscriber) {
    const dispose = subscriber[Symbol.dispose];
    if (typeof dispose === 'function') dispose.call(subscriber);
  }
}

// Sibling sessions share delivery ownership; Node retention deduplicates across tabs.
const recoveringScopes = new Map<
  string,
  ReturnType<typeof Deferred.makeUnsafe<void>>
>();

/** Own one replica's journal scope and old-session delivery without staging again. */
export function recoverStagedCommands<
  COMMAND extends IOriginalCommand,
  RESOLUTION extends IResolution,
>(props: {
  prefix: string;
  sessionId: string;
  identityKey(): string | undefined;
  decode(input: unknown): COMMAND;
  resolutionIndex(resolution: RESOLUTION): number;
  attachment(nodeId: string): IStagedCommandAttachment<COMMAND> | null;
  isActive(): boolean;
  originating(command: COMMAND): void;
}) {
  const {
    prefix,
    sessionId,
    identityKey,
    decode,
    resolutionIndex,
    attachment,
    isActive,
    originating,
  } = props;
  const makeScope = (key: string, nodeId: string) => ({
    nodeId,
    identityKey: key,
    journal: makeStagedCommandJournal({
      prefix,
      identityKey: key,
      nodeId,
      decode,
    }),
    coverage: makeRecoveredCommandCoverage<COMMAND, RESOLUTION>({
      nodeId,
      resolutionIndex,
    }),
    pending: new Map<string, COMMAND>(),
    interests: new Map<string, COMMAND>(),
    submitted: new Map<string, () => boolean>(),
    scanned: false,
  });
  let scope: ReturnType<typeof makeScope> | undefined;
  const bind = (nodeId: string) => {
    const key = identityKey();
    if (key === undefined) return undefined;
    if (
      scope === undefined ||
      scope.nodeId !== nodeId ||
      scope.identityKey !== key
    ) {
      scope = makeScope(key, nodeId);
    }
    // Capture the original Node incarnation rather than a later mutable binding.
    const selected = scope;
    return (command: COMMAND) => {
      if (scope === selected && identityKey() === key) {
        selected.pending.set(sessionSubmissionKey(command), command);
        selected.journal.write(command);
      }
    };
  };
  const retainInScope = (
    selected: ReturnType<typeof makeScope>,
    record: INodeRetention,
  ) => {
    const key = sessionSubmissionKey(record);
    const command = selected.interests.get(key);
    if (command !== undefined) {
      selected.interests.set(key, {
        ...command,
        id: null,
        nodeId: record.nodeId,
        nodeIndex: record.nodeIndex,
        pushIndex: record.pushIndex,
      });
    }
    const original = selected.pending.get(key);
    if (original) selected.journal.remove(original);
    selected.pending.delete(key);
    selected.submitted.delete(key);
  };
  const partition = Effect.fn('partitionStagedCommandCoverage')(
    function* (props: {
      coverage: readonly INodeCommandCoverage<RESOLUTION>[];
      checkpoint: IRecoveryCheckpoint;
    }) {
      const { coverage, checkpoint } = props;
      const selected = scope;
      if (selected === undefined) {
        return {
          current: coverage,
          commit() {
            // A replica without a journal has no recovery metadata to commit.
          },
        };
      }
      const validated = yield* selected.coverage.validate({
        coverage,
        checkpoint: { ...checkpoint, sessionId },
      });
      return {
        current: validated.current,
        commit() {
          if (scope !== selected) return;
          validated.commit();
          for (const entry of coverage) {
            if (entry.nodeId === null) continue;
            retainInScope(selected, entry);
            if (entry.resolution !== null) {
              selected.interests.delete(sessionSubmissionKey(entry));
            }
          }
        },
      };
    },
  );

  /*
   * Deliver older sessions' originals to this Node alongside normal live handoff.
   * 1. Serialize recovery for sibling replicas sharing this journal.
   * 2. Scan older submissions in per-session order.
   * 3. Keep submitted originals until the Session installs coverage.
   * 4. Isolate refused sessions and release the journal on every exit.
   */
  const drain = Effect.gen(function* () {
    // 1 — The Node still deduplicates competing recoveries in other tabs.
    const selected = scope;
    if (selected === undefined || !isActive()) return;
    for (;;) {
      const running = recoveringScopes.get(selected.journal.key);
      if (running === undefined) break;
      yield* Deferred.await(running);
      if (scope !== selected || !isActive()) return;
    }
    yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        const completed = Deferred.makeUnsafe<void>();
        recoveringScopes.set(selected.journal.key, completed);
        return completed;
      }),
      () =>
        Effect.gen(function* () {
          // 2 — The live session already owns its SQL outbox. Only import other sessions.
          const deferredSessions = new Set<string>();
          if (!selected.scanned) {
            for (const command of selected.journal.read()) {
              if (command.sessionId === sessionId) continue;
              const key = sessionSubmissionKey(command);
              if (selected.interests.get(key)?.nodeId != null) continue;
              if (!selected.coverage.register(command)) {
                // Keep the original interest. A changed input cannot replace it.
                deferredSessions.add(command.sessionId);
                continue;
              }
              selected.pending.set(key, command);
            }
            selected.scanned = true;
          }
          const active = () => scope === selected && isActive();

          // 3 — A covering view may race the transport in either direction.
          let attached: IStagedCommandAttachment<COMMAND> | null = null;
          const unsent = (command: COMMAND) =>
            command.sessionId !== sessionId &&
            !deferredSessions.has(command.sessionId) &&
            !selected.submitted.get(sessionSubmissionKey(command))?.();
          const delivery = makeOutboxDelivery({
            name: 'stagedCommandOutbox',
            retryTransport: isBrowserOffline,
            isActive: active,
            hasPending: () => [...selected.pending.values()].some(unsent),
            readPage: () =>
              [...selected.pending.values()]
                .filter(unsent)
                .slice(0, 1)
                .map(row => ({ row, index: row.sessionIndex })),
            prepare: rows =>
              Effect.sync(() => {
                for (const command of rows) {
                  const key = sessionSubmissionKey(command);
                  if (!selected.interests.has(key)) {
                    selected.interests.set(key, structuredClone(command));
                  }
                  originating(command);
                }
                return rows;
              }),
            subscriber: () =>
              Effect.tryPromise({
                try: async signal => {
                  attached = attachment(selected.nodeId);
                  if (attached === null) {
                    throw makeZerospinError('node-connection-unavailable');
                  }
                  const acquiring = Promise.resolve(attached.subscriber());
                  const subscriber = await awaitConnectionStep(
                    acquiring,
                    signal,
                  ).catch(error => {
                    void acquiring
                      .then(releaseSubscriber, () => undefined)
                      .catch(() => undefined);
                    throw error;
                  });
                  if (!active() || !attached.isCurrent()) {
                    releaseSubscriber(subscriber);
                    throw makeZerospinError('outbox-source-inactive');
                  }
                  return subscriber;
                },
                catch: nodeRpcErrorFor([
                  'node-connection-unavailable',
                  'outbox-source-inactive',
                ]),
              }),
            release: releaseSubscriber,
            acknowledge: Effect.fn('recordRecoveredSubmission')(function* (
              page: readonly { row: COMMAND; index: number }[],
            ) {
              const submission = attached;
              if (!submission?.isCurrent()) {
                return yield* makeZerospinError('outbox-source-inactive');
              }
              const key = sessionSubmissionKey(page[0]!.row);
              if (selected.pending.has(key)) {
                selected.submitted.set(key, () => submission.isCurrent());
              }
            }),
            recordFailure: page =>
              Effect.sync(() => {
                for (const entry of page) {
                  deferredSessions.add(entry.row.sessionId);
                }
              }),
          });

          // 4 — Continue with independent sessions even if one cannot be delivered.
          while (active() && [...selected.pending.values()].some(unsent)) {
            // A refused old session must not block live handoff or other old sessions.
            yield* delivery.drain().pipe(Effect.catch(() => Effect.void));
          }
        }),
      completed =>
        Effect.sync(() => {
          recoveringScopes.delete(selected.journal.key);
          Deferred.doneUnsafe(completed, Effect.void);
        }),
    );
  }).pipe(
    Effect.catchCause(cause =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
    ),
  );
  return {
    bind,
    partition,
    drain,
    journalChanged: (key: string | null) => {
      if (
        scope === undefined ||
        key === null ||
        !key.startsWith(scope.journal.key)
      ) {
        return false;
      }
      scope.scanned = false;
      return true;
    },
    prepareSubscriptionCommands(
      journal?: ITabJournalSnapshot<COMMAND>,
    ): readonly COMMAND[] {
      // Register the bootstrap originals before subscribing. An exact retry may
      // never produce a later delta, so the first snapshot must cover it.
      if (journal) {
        const { nodeId, commands } = journal;
        const key = identityKey();
        if (key === undefined) throw makeZerospinError('node-tab-detached');
        if (scope && (scope.nodeId !== nodeId || scope.identityKey !== key)) {
          throw makeZerospinError('node-epoch-changed');
        }
        scope ??= makeScope(key, nodeId);
        for (const command of commands) {
          if (command.sessionId === sessionId) continue;
          if (!scope.coverage.register(command)) {
            throw makeZerospinError('node-command-input-conflict');
          }
          const position = sessionSubmissionKey(command);
          scope.pending.set(position, command);
          if (!scope.interests.has(position)) {
            scope.interests.set(position, command);
          }
          originating(command);
        }
      }
      return scope === undefined ? [] : [...scope.interests.values()];
    },
    reset: (options?: { preservePending?: boolean }) => {
      if (options?.preservePending === true) {
        scope?.submitted.clear();
        scope?.coverage.resetResolutions();
      } else {
        scope = undefined;
      }
    },
  };
}

export type IStagedCommandRecovery<
  COMMAND extends IOriginalCommand,
  RESOLUTION extends IResolution,
> = ReturnType<typeof recoverStagedCommands<COMMAND, RESOLUTION>>;
