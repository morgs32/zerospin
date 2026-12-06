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
  IContractFailure,
  IContractInput,
  IContractProgramInput,
  IContractRelease,
} from './types.ts';

/** Run the shared program and validate its complete output without applying operations. */
export const evaluateContract = Effect.fn('evaluateContract')(
  function* (props: {
    contract: Pick<
      IContractRelease,
      | 'payload'
      | 'claims'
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
        input: IContractProgramInput<IContractInput>,
      ) => Effect.Effect<unknown, IContractFailure, unknown>;
    };
    input: Omit<IContractInput, 'failures'>;
  }) {
    const { contract, callbacks, input } = props;
    const projectedModels = new Set(Object.keys(contract.models));
    mapValues(contract.models, (projection, name) =>
      assertReadProjection({
        projection,
        projectedModels,
        model: input.db.models[name],
        context: `Contract ${contract.commandName}`,
      }),
    );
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
    return yield* runContractProgram({
      contract,
      program: callbacks.program,
      input: callbackInput,
    });
  },
);
export type IEvaluateContractError = Effect.Error<
  ReturnType<typeof evaluateContract>
>;
