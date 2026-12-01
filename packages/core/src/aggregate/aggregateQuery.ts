import type * as Effect from 'effect/Effect';
import type * as Schema from 'effect/Schema';

import type { IContractReadDb } from '../contracts/make/makeContractReadDb.ts';
import type { IAnyModels } from '../models/types.ts';

export interface IAggregateQuery<MODELS extends IAnyModels = IAnyModels> {
  readonly input: Schema.Decoder<unknown>;
  execute(
    db: IContractReadDb<MODELS>,
    input: unknown,
  ): Effect.Effect<unknown, unknown>;
}
