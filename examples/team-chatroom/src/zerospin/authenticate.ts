import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { memberIdentity } from './memberIdentity.ts';
import { verifyClerkSession } from './verifyClerkSession.ts';

const credentialsSchema = Schema.Struct({ token: Schema.NonEmptyString });
export const authentication = {
  identity: memberIdentity,
  credentialsSchema,
  authenticate: ({
    aggregateId,
    credentials,
  }: {
    aggregateId: string;
    credentials: typeof credentialsSchema.Type;
  }) =>
    Effect.tryPromise({
      try: async () => {
        const { env } = await import('cloudflare:workers');
        const userId = await verifyClerkSession(
          new Request('https://team-chatroom.zerospin.localhost', {
            headers: { Authorization: 'Bearer ' + credentials.token },
          }),
          env,
        );
        if (!userId) throw new Error('Invalid Clerk session');
        return { identity: { userId }, claims: {} };
      },
      catch: () => makeZerospinError('clerk-session-invalid'),
    }),
};
