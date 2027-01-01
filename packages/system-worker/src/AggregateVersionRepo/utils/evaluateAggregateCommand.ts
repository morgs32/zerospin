import { evaluatePreparedContract } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeActorContractReadDb } from '@zerospin/core/contracts/make/makeActorContractReadDb';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { encodeContractResult } from '@zerospin/core/contracts/resultCodec';
import { validateAggregateCommand } from '@zerospin/core/contracts/validateAggregateCommand';
import { resolveModels } from '@zerospin/core/models/selectionModels';
import { makeFn } from '@zerospin/logger';
import type * as Effect from 'effect/Effect';

import type { readAggregateCommandTx } from './readAggregateCommandTx.js';
import type { resolveAggregateExecution } from './resolveAggregateExecution.js';

/** Evaluate owner guards and the prepared invocation before applying writes. */
export const evaluateAggregateCommand = makeFn(
  'AggregateVersionRepo.evaluateAggregateCommand',
)(function* (
  tx: Parameters<typeof readAggregateCommandTx>[0],
  executionAggregateRelease: Parameters<typeof resolveAggregateExecution>[1],
  execution: Effect.Success<ReturnType<typeof resolveAggregateExecution>>,
) {
  const {
    executionContract: contract,
    actorClaims,
    access,
    invocation,
  } = execution;
  const selection = yield* validateAggregateCommand({
    aggregateRelease: executionAggregateRelease,
    command: invocation.command,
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
      ? makeContractReadDb({
          db: tx,
          ...resolveModels(executionAggregateRelease),
        })
      : makeActorContractReadDb({
          db: tx,
          ...selection,
          models: contract.models,
        });
  const evaluated = yield* evaluatePreparedContract(invocation, db);
  const encodedResult = yield* encodeContractResult(contract, evaluated.result);
  return { operations: evaluated.operations, encodedResult, selection };
});
