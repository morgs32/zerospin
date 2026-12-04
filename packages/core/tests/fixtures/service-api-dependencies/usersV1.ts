import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const users = defineService({ name: 'users' });
export const findUsername = {
  input: Schema.String,
  execute: (_db: unknown, id: string) => Effect.succeed(id.toLowerCase()),
};
export const usersV1 = makeServiceRelease(users, {
  version: 1,
  models: {},
  api: { findUsername },
});
