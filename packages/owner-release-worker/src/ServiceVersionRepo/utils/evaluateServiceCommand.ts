import { evaluatePreparedContract } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeActorContractReadDb } from '@zerospin/core/contracts/make/makeActorContractReadDb';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { encodeContractResult } from '@zerospin/core/contracts/resultCodec';
import { validateServiceCommand } from '@zerospin/core/contracts/validateServiceCommand';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import { makeFn } from '@zerospin/logger';
import type * as Effect from 'effect/Effect';

import type { readServiceOccurrenceTx } from './readServiceOccurrenceTx.js';
import type { resolveServiceExecution } from './resolveServiceExecution.js';

/** Evaluate owner guards and the prepared invocation before applying writes. */
export const evaluateServiceCommand = makeFn(
  'ServiceVersionRepo.evaluateServiceCommand',
)(function* (
  tx: Parameters<typeof readServiceOccurrenceTx>[0],
  command: Parameters<typeof resolveServiceExecution>[0],
  executionRelease: Parameters<typeof resolveServiceExecution>[1],
  execution: Effect.Success<ReturnType<typeof resolveServiceExecution>>,
) {
  const {
    executionContract: contract,
    actorClaims,
    access,
    invocation,
  } = execution;
  const selection = yield* validateServiceCommand({
    serviceRelease: executionRelease,
    command,
    contract,
    db: tx,
    payload: invocation.payload,
    claims: actorClaims,
    scheduledIdentity: execution.scheduledIdentity,
    actorAccess:
      access === undefined ? undefined : { _tag: 'Authorized', access },
  });
  const db =
    selection === undefined
      ? makeContractReadDb({ db: tx, ...resolveModels(executionRelease) })
      : makeActorContractReadDb({
          db: tx,
          ...selection,
          models: contract.models,
        });
  const evaluated = yield* evaluatePreparedContract(invocation, db);
  const encodedResult = yield* encodeContractResult(contract, evaluated.result);
  return { operations: evaluated.operations, encodedResult, selection };
});
