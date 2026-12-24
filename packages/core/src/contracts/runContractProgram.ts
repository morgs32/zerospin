import { mapParseError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';
import { isIdentityField } from '../identity/makeIdentity.ts';

import { validateFailure } from './failureCodec.ts';
import type {
  IOperationDefinitions,
  IRecordingOperations,
} from './operationDefinition.ts';
import { validateContractResult } from './resultCodec.ts';
import type {
  IContractInput,
  IContractOutput,
  IContractProgram,
  IContractRelease,
} from './types.ts';

const isolateCodec = <A, E>(program: Effect.Effect<A, E>) =>
  program.pipe(Effect.updateContext<never, never>(() => Context.empty()));

export function makeRecordingOperations<
  DEFINITIONS extends IOperationDefinitions,
>(
  definitions: DEFINITIONS,
  recorded: IContractOutput[],
): IRecordingOperations<DEFINITIONS>;
export function makeRecordingOperations(
  definitions: IOperationDefinitions,
  recorded: IContractOutput[],
): unknown {
  return mapValues(
    definitions,
    definition => (props: never) =>
      Effect.suspend(() => definition.make(props)).pipe(
        Effect.tap(operation => Effect.sync(() => recorded.push(operation))),
        Effect.asVoid,
      ),
  );
}

/**
 * evaluateContract needs an ordered batch and a domain result. A refusal or an
 * invalid result must leave the caller with no operations to apply.
 *
 * 1. Collect descriptions as the program yields operations.
 * 2. Run the program under the contract failure policy.
 * 3. Validate the complete batch and result.
 */
export const runContractProgram = Effect.fn('runContractProgram')(
  function* (props: {
    contract: Pick<
      IContractRelease,
      | 'payload'
      | 'commandName'
      | 'version'
      | 'failures'
      | 'operations'
      | 'operationsSchema'
      | 'result'
    >;
    program: IContractProgram;
    input: IContractInput;
  }) {
    const { contract, input, program } = props;

    // 1 — Each invocation owns its list. Constructing a recording Effect without
    // yielding it contributes nothing.
    const recorded: IContractOutput[] = [];
    const operations = makeRecordingOperations(contract.operations, recorded);
    const authored = Effect.suspend(() => {
      if (
        input.aggregateId !== undefined &&
        Object.values(contract.payload).some(isIdentityField)
      ) {
        const { aggregateId, db, failures, payload } = input;
        return program({ aggregateId, db, failures, payload, operations });
      }
      return program({ ...input, operations });
    });

    // 2 — A declared failure must match this contract before it can be returned as
    // a business refusal.
    const resultValue = yield* runAuthoredCallback({
      program: authored,
      code: 'contract-program-failed',
      validateBusinessFailure: failure =>
        validateFailure(contract, failure, 'contract'),
    });

    // 3 — Check the collected values against this release’s operation schema with
    // an empty Effect context. A successful individual recording cannot
    // establish that the entire batch is valid.
    const batch = yield* isolateCodec(
      Schema.decodeUnknownEffect(Schema.toType(contract.operationsSchema))(
        recorded,
        {
          onExcessProperty: 'error',
        },
      ).pipe(
        mapParseError({
          code: 'contract-program-operation-invalid',
          prefix: 'Invalid complete contract operation batch',
        }),
      ),
    );
    const result = yield* validateContractResult(contract, resultValue);
    return { operations: Object.freeze([...batch]), result };
  },
);
