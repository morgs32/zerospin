import { evaluatePreparedContract } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeActorContractReadDb } from '@zerospin/core/contracts/make/makeActorContractReadDb';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { encodeContractResult } from '@zerospin/core/contracts/resultCodec';
import { validateServiceCommand } from '@zerospin/core/contracts/validateServiceCommand';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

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
  const { executionContract: contract, actorClaims, invocation } = execution;
  yield* validateServiceCommand({
    serviceRelease: executionRelease,
    actorName: command.kind === 'actor' ? command.actorName : undefined,
    contract,
    db: tx,
    command: invocation.command,
    payload: invocation.payload,
    claims: actorClaims,
  });
  let db;
  if (command.kind === 'actor') {
    const actor = executionRelease.actors[command.actorName];
    if (actor === undefined) {
      return yield* makeZerospinError('service-command-actor-forbidden');
    }
    const identity = actor.name === 'system' ? {} : actorClaims?.identity;
    if (!Schema.is(Schema.Record(Schema.String, Schema.Unknown))(identity)) {
      return yield* makeZerospinError('service-command-claims-invalid');
    }
    db = makeActorContractReadDb({ db: tx, actor, identity });
  } else {
    db = makeContractReadDb({ db: tx, models: executionRelease.models });
  }
  const evaluated = yield* evaluatePreparedContract(invocation, db);
  const encodedResult = yield* encodeContractResult(contract, evaluated.result);
  return { operations: evaluated.operations, encodedResult };
});
