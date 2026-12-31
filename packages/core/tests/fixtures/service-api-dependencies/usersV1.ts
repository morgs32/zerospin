import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const users = defineService({ name: 'users' });
export const findUsername = {
  input: Schema.String,
  execute: (
    _db: unknown,
    id: string,
  ): Effect.Effect<string, 'username-required'> =>
    id ? Effect.succeed(id.toLowerCase()) : Effect.fail('username-required'),
};
export const usersV1 = makeService({
  definition: users,
  version: 1,
  models: {},
  api: { findUsername },
});
