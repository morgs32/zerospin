import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import { scopeContractReadDb } from './make/makeContractReadDb.ts';
import {
  assertReadProjection,
  makeProjectedReadModels,
} from './readProjection.ts';
import { runContractGuard } from './runContractGuard.ts';
import { runContractProgram } from './runContractProgram.ts';
import type {
  ICommand,
  IContractFailure,
  IContractInput,
  IContractProgram,
  IContractRelease,
} from './types.ts';

/**
 * The guard and program share the contract's read permissions. The caller owns the
 * transaction that can apply the validated output.
 *
 * 1. Check the release against each declared read projection.
 * 2. Run the guard with the restricted database.
 * 3. Delegate recording to runContractProgram.
 */
export const evaluateContract = Effect.fn('evaluateContract')(
  function* (props: {
    contract: Pick<
      IContractRelease,
      | 'payload'
      | 'failures'
      | 'commandName'
      | 'version'
      | 'external'
      | 'models'
      | 'result'
      | 'operations'
      | 'operationsSchema'
    >;
    callbacks: {
      guard: (
        input: IContractInput,
      ) => Effect.Effect<void, IContractFailure, unknown>;
      program: (
        input: Parameters<IContractProgram>[0],
        commandId?: ICommand['id'],
      ) => ReturnType<IContractProgram>;
    };
    commandId: ICommand['id'] | undefined;
    input: Omit<IContractInput, 'failures'>;
  }) {
    const { contract, callbacks, commandId, input } = props;

    // 1 — Validate references against the full set of projected models before
    // exposing a query handle to either callback.
    const projectedModels = new Set(Object.keys(contract.models));
    mapValues(contract.models, (projection, name) =>
      assertReadProjection({
        projection,
        projectedModels,
        model: input.db.models[name],
        context: `Contract ${contract.commandName}`,
      }),
    );

    // 2 — The guard can refuse using the same rows the program would see. It has
    // no operation recorders.
    const db = scopeContractReadDb(
      input.db,
      makeProjectedReadModels(contract.models),
    );
    const callbackInput = { ...input, failures: contract.failures, db };
    yield* runContractGuard({
      contract,
      guard: callbacks.guard,
      input: callbackInput,
    });

    // 3 — Only a successful guard reaches the program. No recorded operation has
    // changed a resource yet.
    return yield* runContractProgram({
      contract,
      program:
        commandId === undefined
          ? callbacks.program
          : programInput => callbacks.program(programInput, commandId),
      input: callbackInput,
    });
  },
);
export type IEvaluateContractError = Effect.Error<
  ReturnType<typeof evaluateContract>
>;
