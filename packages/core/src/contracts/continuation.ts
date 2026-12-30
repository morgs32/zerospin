import {
  isZerospinError,
  PublicFailureSchema,
  recognizeZerospinError,
  type IRecognizedFailure,
} from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import * as SchemaTransformation from 'effect/SchemaTransformation';

import type { IInferCommandPayload } from '../models/types.ts';

import type { ICommandOutcome } from './CommandOutcomeSchema.ts';
import type { IExternalContractDefinition } from './externalContract.ts';
import {
  ExternalRequestFailureSchema,
  type IExternalOutcome,
} from './ExternalOutcomeSchema.ts';
import { getFailuresCodec } from './failures.ts';
import { CommandDate } from './makeCommandPayloadCodec.ts';
import type {
  IAggregateContractRelease,
  IContractRelease,
  IInferContractResult,
  IInferFailure,
  IServiceContractRelease,
} from './types.ts';

export type IContinuationSource =
  | (IContractRelease & {
      readonly external?: never;
      readonly agentResource?: never;
      readonly continues?: never;
    })
  | IExternalContractDefinition['definition'];

export type IContinuationRelease<
  SOURCE extends IContinuationSource = IContinuationSource,
> = (IAggregateContractRelease | IServiceContractRelease) &
  IContinuationBinding<SOURCE>;

export type IContinuationBinding<SOURCE extends IContinuationSource> = {
  readonly continues: SOURCE;
  readonly continuationCodec: Schema.fromJsonString<
    Schema.Codec<IContinuationInput<SOURCE>, unknown>
  >;
  readonly external?: never;
  readonly agentResource?: never;
};

export type IContinuationInput<SOURCE extends IContinuationSource> = Readonly<{
  payload: IInferCommandPayload<SOURCE['payload']>;
  outcome: SOURCE extends IContractRelease
    ?
        | ICommandOutcome<
            [IInferContractResult<SOURCE>] extends [void]
              ? null
              : IInferContractResult<SOURCE>,
            IRecognizedFailure<IInferFailure<SOURCE>>
          >
        | { readonly _tag: 'AdmissionRefused' }
    : SOURCE extends IExternalContractDefinition['definition']
      ? IExternalOutcome<SOURCE['response']['Type']>
      : never;
}>;

/** The operation's own codecs define the complete frozen input, including its original time. */
export function makeContinuationCodec(source: IContinuationSource) {
  return Schema.fromJsonString(
    makeContinuationInput(
      source,
      makeShapeCodecs(source.payload).portableCompleteCodec,
    ),
  );
}

export function makeContinuationInput<
  PAYLOAD extends Schema.Codec<unknown, unknown>,
>(
  source:
    | Pick<IContractRelease, 'result' | 'failures'>
    | Pick<IExternalContractDefinition['definition'], 'response'>,
  payload: PAYLOAD,
) {
  if ('response' in source) {
    return Schema.Struct({
      payload,
      outcome: Schema.Union([
        Schema.Struct({
          _tag: Schema.Literal('Success'),
          success: source.response,
          recordedAt: CommandDate,
        }),
        Schema.Struct({
          _tag: Schema.Literal('Failure'),
          failure: ExternalRequestFailureSchema,
          recordedAt: CommandDate,
        }),
      ]),
    });
  }

  const failures = getFailuresCodec(source.failures);
  const Failure = PublicFailureSchema.check(
    Schema.makeFilter(
      wire =>
        wire.scope === undefined ||
        Result.isSuccess(
          Schema.decodeUnknownResult(failures)(wire, {
            onExcessProperty: 'error',
          }),
        ) ||
        'Invalid declared command failure',
    ),
  ).pipe(
    Schema.decodeTo(
      Schema.declare(
        (value): value is IRecognizedFailure<IInferFailure<IContractRelease>> =>
          isZerospinError(value) &&
          'toJson' in value &&
          typeof value.toJson === 'function' &&
          Schema.is(PublicFailureSchema)(value.toJson()),
      ),
      SchemaTransformation.transform({
        decode: wire => recognizeZerospinError(failures, wire),
        encode: known => known.toJson(),
      }),
    ),
  );
  return Schema.Struct({
    payload,
    outcome: Schema.Union([
      Schema.Struct({
        _tag: Schema.Literal('Success'),
        success: source.result ?? Schema.Null,
        finalizedAt: CommandDate,
      }),
      Schema.Struct({
        _tag: Schema.Literal('Failure'),
        failure: Failure,
        finalizedAt: CommandDate,
      }),
      Schema.Struct({ _tag: Schema.Literal('AdmissionRefused') }),
    ]),
  });
}
