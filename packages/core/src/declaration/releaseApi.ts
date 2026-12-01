import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAnyModels } from '../models/types.ts';

export interface IReleaseApiMethod<MODELS extends IAnyModels = IAnyModels> {
  readonly input: Schema.Decoder<unknown>;
  execute(
    db: IContractReadDb<MODELS>,
    input: unknown,
  ): Effect.Effect<unknown, unknown>;
}

export type IReleaseApi<MODELS extends IAnyModels = IAnyModels> = Readonly<
  Record<string, IReleaseApiMethod<MODELS>>
>;

export type IReleaseApiDefinition<
  MODELS extends IAnyModels,
  API extends IReleaseApi<MODELS>,
> = API & {
  [K in keyof API]: {
    execute: (
      db: IContractReadDb<NoInfer<MODELS>>,
      input: NoInfer<API[K]['input']['Type']>,
    ) => Effect.Effect<unknown, unknown>;
  };
};

// Cap’n Web resolves these names on the local stub or pipelined promise.
const rpcMembers = new Set([
  'then',
  'catch',
  'finally',
  'dup',
  'map',
  'onRpcBroken',
]);

export const ReleaseApiSchema = Schema.Record(
  Schema.NonEmptyString.check(
    Schema.makeFilter(
      name =>
        (!(name in Object.prototype) && !rpcMembers.has(name)) ||
        `Reserved release API method: ${name}`,
    ),
  ),
  Schema.declare<IReleaseApiMethod>(
    (value): value is IReleaseApiMethod =>
      typeof value === 'object' &&
      value !== null &&
      'input' in value &&
      Schema.isSchema(value.input) &&
      'execute' in value &&
      typeof value.execute === 'function',
  ),
);
