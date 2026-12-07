import { mapParseError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';

import { validateFailure } from './failureCodec.ts';
import type {
  IOperationDefinitions,
  IRecordingOperations,
} from './operationDefinition.ts';
import { validateContractResult } from './resultCodec.ts';
import type {
  IContractFailure,
  IContractInput,
  IContractOutput,
  IContractProgramInput,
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

/** Execute one authored program and validate its complete recorded output. */
export const runContractProgram = Effect.fn('runContractProgram')(
  function* (props: {
    contract: Pick<
      IContractRelease,
      | 'commandName'
      | 'version'
      | 'failures'
      | 'operations'
      | 'operationsSchema'
      | 'result'
    >;
    program: (
      input: IContractProgramInput<IContractInput>,
    ) => Effect.Effect<unknown, IContractFailure, unknown>;
    input: IContractInput;
  }) {
    const { contract, input, program } = props;
    const recorded: IContractOutput[] = [];
    const operations = makeRecordingOperations(contract.operations, recorded);
    const authored = Effect.suspend(() => program({ ...input, operations }));
    const resultValue = yield* runAuthoredCallback({
      program: authored,
      code: 'contract-program-failed',
      validateBusinessFailure: failure =>
        validateFailure(contract, failure, 'contract'),
    });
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
