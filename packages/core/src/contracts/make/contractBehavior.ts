import type { IFrameworkError } from '@zerospin/error';
import type { ITypeError } from '@zerospin/shapes';
import type { Effect, Schema } from 'effect';

import type { IFailures, IFailureType } from '../failures.ts';

type IContractCallback = (...args: never[]) => unknown;

export type IResultSchemaType<SCHEMA> = [SCHEMA] extends [never]
  ? void
  : SCHEMA extends Schema.Codec<infer RESULT, unknown>
    ? RESULT
    : void;

// A program must work with every possible codec. A single union codec can
// accept a union result, but a choice between two codecs may not.
type IAcceptsResult<SCHEMA, RESULT> = SCHEMA extends unknown
  ? [RESULT] extends [IResultSchemaType<SCHEMA>]
    ? true
    : false
  : never;

export type IRequireProgram<SCHEMA, DEFAULT_RESULT> =
  IAcceptsResult<SCHEMA, DEFAULT_RESULT> extends true
    ? unknown
    : { program: IContractCallback };

export type IValidProgramOutput<PROGRAM, SCHEMA> =
  IAcceptsResult<SCHEMA, Effect.Success<PROGRAM>> extends true
    ? unknown
    : ITypeError<'Contract program result must match its declared result codec'>;

export type IContractCallbacks = {
  guard?: unknown;
  program?: unknown;
};

/** An optional replacement can leave the preceding callback in use. */
export type IEffectiveCallback<
  CALLBACKS,
  KEY extends keyof IContractCallbacks,
  NEW,
  PREVIOUS,
> = [CALLBACKS] extends [Record<KEY, IContractCallback>] ? NEW : NEW | PREVIOUS;

export type IHasSharedProgram<CALLBACKS, PREVIOUS = false> = [
  CALLBACKS,
] extends [Record<'program', IContractCallback>]
  ? true
  : PREVIOUS;

export type IEffectiveResult<CALLBACKS, RESULT, PREVIOUS = undefined> = [
  CALLBACKS,
] extends [Record<'result', Schema.Codec<unknown, unknown>>]
  ? RESULT
  : RESULT | PREVIOUS;

type IFirstArgument<CALLBACK> = CALLBACK extends (
  ...args: infer ARGS
) => unknown
  ? ARGS[0]
  : never;

export type ICallbackInput<
  CALLBACKS,
  KEY extends keyof IContractCallbacks,
> = KEY extends keyof CALLBACKS ? IFirstArgument<CALLBACKS[KEY]> : never;

export type IDeclaredContractFailure<FAILURE extends IFailures> =
  | IFrameworkError
  | Extract<IFailureType<FAILURE>, { readonly scope: 'contract' }>;

export type IOnlyContractFields<PROPS, EXTRA extends string> = Record<
  Exclude<
    keyof PROPS,
    | keyof IContractCallbacks
    | 'version'
    | 'models'
    | 'operations'
    | 'failures'
    | 'result'
    | EXTRA
  >,
  never
>;

export type IRequireCompatibleCallback<
  KEY extends string,
  PREVIOUS_INPUT,
  NEXT_INPUT,
> = [NonNullable<PREVIOUS_INPUT>] extends [never]
  ? unknown
  : IAcceptsInput<NonNullable<PREVIOUS_INPUT>, NEXT_INPUT> extends true
    ? unknown
    : Record<KEY, IContractCallback>;

type IAcceptsInput<PREVIOUS_INPUT, NEXT_INPUT> = PREVIOUS_INPUT extends unknown
  ? [NEXT_INPUT] extends [PREVIOUS_INPUT]
    ? true
    : false
  : never;

export type IRequireCompatibleFailure<
  KEY extends string,
  PREVIOUS_EFFECT,
  FAILURE extends IFailures,
> = [Effect.Error<PREVIOUS_EFFECT>] extends [IDeclaredContractFailure<FAILURE>]
  ? unknown
  : Record<KEY, IContractCallback>;
