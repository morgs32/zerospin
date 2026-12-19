import { isZerospinError, makeZerospinError } from '@zerospin/error';
import { Cause, Clock, Effect, Exit, type Scope } from 'effect';

import { encodePayload } from '../contracts/encodePayload.ts';
import type {
  IAnyContracts,
  IInferContractExecutionRequirements,
} from '../contracts/types.ts';
import type { ITx } from '../drizzle/types.ts';
import { withSavepoint } from '../drizzle/withSavepoint.ts';
import { evaluateSynchronousSavepoint } from '../sessionExecution/evaluateSynchronousSavepoint.ts';

import type { IAgentRelease } from './AgentReleaseSchema.ts';
import { resolveAgentCommand } from './makeAgentCommandRef.ts';
import {
  AgentViewStorageError,
  type makeAgentStagingView,
} from './makeAgentStagingView.ts';
import {
  bindAgentQueryDb,
  type IAgentWakeCapabilities,
  type IAgentWakeRule,
} from './makeAgentWake.ts';
import type { pendingAgentWakesDbConfig } from './pendingAgentWakesDbConfig.ts';

export type IAgentStagedCommand = Omit<
  typeof pendingAgentWakesDbConfig.tables.pendingAgentCommands.codec.Type,
  'pushIndex'
>;

type IAgentWake<CONTRACTS extends IAnyContracts = IAnyContracts> = {
  tx: ITx;
  agent: IAgentRelease;
  ownerContracts: CONTRACTS;
  rule: IAgentWakeRule;
  scheduled: { resourceId: string; at: number };
  aggregateId?: string | undefined;
  view: ReturnType<typeof makeAgentStagingView>;
  pending: readonly IAgentStagedCommand[];
  enqueue(tx: ITx, command: IAgentStagedCommand): Effect.Effect<void, unknown>;
};

/*
 * Build a temporary optimistic view for one pending occurrence. Only
 * successful command inputs escape to the transaction that consumed it.
 *
 * 1. Replay existing predictions over the confirmed view.
 * 2. Bind reads and staging to the current callback.
 * 3. Run the program and handle eligible failures.
 * 4. Discard speculative writes before queuing successful inputs.
 */
export function runAgentWake<CONTRACTS extends IAnyContracts>(
  props: IAgentWake<CONTRACTS>,
): Effect.Effect<
  void,
  unknown,
  keyof CONTRACTS extends never
    ? never
    : Exclude<
        IInferContractExecutionRequirements<CONTRACTS[keyof CONTRACTS]>,
        Scope.Scope
      >
>;
export function runAgentWake(props: IAgentWake) {
  return Effect.fn('Agent.runWake')(function* () {
    const {
      agent,
      scheduled,
      rule,
      ownerContracts,
      view,
      tx: wakeTx,
      pending,
      aggregateId,
      enqueue,
    } = props;
    const services = yield* Effect.context<unknown>();

    const stages: IAgentStagedCommand[] = [];
    const discardProjection = Symbol('discard Agent optimistic projection');
    yield* withSavepoint({
      tx: wakeTx,
      program: ({ tx }) =>
        Effect.gen(function* () {

          // 1 — A new confirmation may invalidate a prediction. Its frozen delivery survives.
          for (const previous of pending) {
            yield* evaluateSynchronousSavepoint({
              tx,
              program: ({ tx }) => view.evaluate(tx, previous, aggregateId),
            }).pipe(
              Effect.catch(error => {
                if (
                  isZerospinError(error) &&
                  ('scope' in error ||
                    [
                      'agent-operation-unique-conflict',
                      'operation-row-not-found',
                      'operation-referential-integrity-failed',
                      'operation-move-precondition-failed',
                      'service-resource-deleted',
                    ].includes(error.code))
                ) {
                  return Effect.void;
                }
                return Effect.fail(error);
              }),
            );
          }

          // 2 — Each stage gets a savepoint so a caught refusal preserves earlier stages.
          const invoke = (programTx: ITx, failure?: Cause.Cause<unknown>) =>
            Effect.gen(function* () {
              let open = true;
              const ensureOpen = () => {
                if (!open) {
                  throw new Error('Agent wake capabilities are closed');
                }
              };
              const read = view.read(programTx);
              const db = bindAgentQueryDb({
                modelsDb: agent.db,
                read: query => {
                  ensureOpen();
                  return read(query);
                },
              });
              const stageCommand: IAgentWakeCapabilities['stageCommand'] = (
                ref,
                payload,
              ) =>
                Effect.gen(function* () {
                  ensureOpen();
                  if (!Object.is(agent.contracts[ref.commandName], ref)) {
                    return yield* makeZerospinError(
                      'agent-command-not-granted',
                    );
                  }
                  const contract = resolveAgentCommand(ref, ownerContracts);
                  if (contract === undefined) {
                    return yield* makeZerospinError(
                      'agent-contract-unavailable',
                    );
                  }
                  const stage = {
                    commandName: contract.commandName,
                    contractVersion: contract.version,
                    payload: yield* encodePayload(contract, {
                      version: contract.version,
                      payload,
                    }),
                    appliedAt: yield* Clock.currentTimeMillis,
                  };
                  const result = yield* evaluateSynchronousSavepoint({
                    tx: programTx,
                    program: ({ tx }) => view.evaluate(tx, stage, aggregateId),
                  });
                  stages.push(stage);
                  return result;
                }).pipe(Effect.provideContext(services));
              const context = {
                resourceId: scheduled.resourceId,
                at: scheduled.at,
                db,
                stageCommand,
              };
              try {
                if (failure === undefined) yield* rule.onWake.program(context);
                else yield* rule.onWake.onFailure({ ...context, failure });
              } finally {
                open = false;
              }
            });

          // 3 — Discard the failed program’s stages before onFailure. Interruptions and
          // storage errors must escape to the outer wake transaction.
          const program = yield* Effect.exit(
            withSavepoint({ tx, program: ({ tx }) => invoke(tx) }),
          );
          if (Exit.isFailure(program)) {
            stages.length = 0;
            if (
              program.cause.reasons.some(
                reason =>
                  Cause.isInterruptReason(reason) ||
                  (Cause.isDieReason(reason) &&
                    reason.defect instanceof AgentViewStorageError) ||
                  (Cause.isFailReason(reason) &&
                    isZerospinError(reason.error) &&
                    reason.error.code === 'drizzle-savepoint-failed'),
              )
            ) {
              return yield* Effect.failCause(program.cause);
            }
            yield* invoke(tx, program.cause);
          }

          // 4 — Only this sentinel rolls back the temporary view while retaining stages.
          return yield* Effect.fail(discardProjection);
        }),
    }).pipe(
      Effect.catchIf(
        error => error === discardProjection,
        () => Effect.void,
      ),
    );
    for (const stage of stages) yield* enqueue(wakeTx, stage);
  })();
}
