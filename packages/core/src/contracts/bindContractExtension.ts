import '@zerospin/server-only';
import { mapParseError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';

import { validateFailure } from './failureCodec.ts';
import {
  scopeContractReadDb,
  type IContractReadDb,
} from './make/makeContractReadDb.ts';
import {
  isOperationDefinition,
  type IOperationDefinitions,
  type IProgramServices,
  type IRecordsOperations,
} from './operationDefinition.ts';
import { deriveOperationsSchema } from './operationSchema.ts';
import {
  assertReadProjection,
  makeProjectedReadModels,
  type IAssertReadProjections,
  type IProjectedReadModels,
  type IReadProjections,
} from './readProjection.ts';
import { makeRecordingOperations } from './runContractProgram.ts';
import type {
  IContractExtensionIdentity,
  IContractExtensionInput,
  IContractFailure,
  IContractOutput,
  IContractProgramInput,
  IContractRelease,
} from './types.ts';

export type IExtensionProgramProps<
  CONTRACT extends IContractRelease,
  MODELS extends IReadProjections,
  OPERATIONS extends IOperationDefinitions,
  INPUT extends IContractExtensionIdentity,
  PROGRAM extends Effect.Effect<void, IContractFailure, unknown>,
> = {
  models: MODELS & IAssertReadProjections<NoInfer<MODELS>>;
  operations: OPERATIONS;
  program(
    input: IContractProgramInput<
      IContractExtensionInput<
        CONTRACT['payload'],
        IProjectedReadModels<MODELS>,
        CONTRACT['failures'],
        INPUT
      >,
      NoInfer<OPERATIONS>
    >,
  ): PROGRAM;
};

export function bindContractExtension<
  CONTRACT extends IContractRelease,
  MODELS extends IReadProjections,
  OPERATIONS extends IOperationDefinitions,
  INPUT extends IContractExtensionIdentity,
  PROGRAM extends Effect.Effect<void, IContractFailure, unknown>,
>(
  source: CONTRACT,
  props: IExtensionProgramProps<CONTRACT, MODELS, OPERATIONS, INPUT, PROGRAM>,
  spanName: string,
  extensionIdentity: (input: INPUT) => INPUT,
) {
  const operations = Object.freeze({ ...props.operations });
  const program = Schema.decodeUnknownSync(
    Schema.declare(
      (
        value,
      ): value is (
        input: IContractProgramInput<
          INPUT & {
            db: IContractReadDb;
            failures: IContractRelease['failures'];
            payload: unknown;
          },
          OPERATIONS
        >,
      ) => Effect.Effect<
        void,
        Effect.Error<PROGRAM>,
        IProgramServices<PROGRAM>
      > => typeof value === 'function',
    ),
  )(props.program);
  const models: MODELS = props.models;
  mapValues(operations, operation => {
    if (!isOperationDefinition(operation)) {
      throw new Error('An extension requires canonical operation declarations');
    }
  });
  const operationSchema = deriveOperationsSchema(operations);
  const payloadSchema = Schema.toType(
    makeShapeCodecs<CONTRACT['payload']>(source.payload).portableCompleteCodec,
  );
  const evaluate = Effect.fn(spanName)(function* (
    input: INPUT & {
      payload: unknown;
      db: IContractReadDb;
    },
  ) {
    const payload = yield* Schema.decodeUnknownEffect(payloadSchema)(
      input.payload,
      {
        onExcessProperty: 'error',
      },
    ).pipe(
      mapParseError({
        code: 'contract-extension-payload-invalid',
        prefix: 'Invalid extension payload',
      }),
    );
    const recorded: IContractOutput[] = [];
    const boundOperations = makeRecordingOperations(operations, recorded);
    const projectedModels = new Set(Object.keys(models));
    mapValues(models, (projection, name) =>
      assertReadProjection({
        projection,
        projectedModels,
        model: input.db.models[String(name)],
        context: `Extension ${source.commandName}`,
      }),
    );
    yield* runAuthoredCallback({
      program: Effect.suspend(() =>
        program({
          ...extensionIdentity(input),
          db: scopeContractReadDb(input.db, makeProjectedReadModels(models)),
          failures: source.failures,
          payload,
          operations: boundOperations,
        }),
      ),
      code: 'contract-program-failed',
      validateBusinessFailure: failure =>
        validateFailure(source, failure, 'contract'),
    });
    const batch = yield* Schema.decodeUnknownEffect(
      Schema.toType(operationSchema),
    )(recorded, {
      onExcessProperty: 'error',
    }).pipe(
      mapParseError({
        code: 'contract-program-operation-invalid',
        prefix: 'Invalid extension operations',
      }),
    );
    return Object.freeze([...batch]);
  });
  const extension = Object.freeze({
    source,
    models: { ...models },
    operations,
    evaluate,
  });
  const declaration: typeof extension & {
    readonly __recordsOperations?: IRecordsOperations<PROGRAM>;
  } = extension;
  return declaration;
}
