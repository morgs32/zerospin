import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const authentication = {
  identity: makeIdentity({ userId: primitives.text() }),
  credentialsSchema: Schema.String,
  authenticate: (props: { credentials: string }) => {
    const { credentials } = props;
    return Effect.succeed({ identity: { userId: credentials }, claims: {} });
  },
};
