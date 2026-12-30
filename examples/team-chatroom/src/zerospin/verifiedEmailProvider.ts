import { createClerkClient } from '@clerk/backend';
import { makeZerospinError, type IAnyError } from '@zerospin/error';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';

export class VerifiedEmailProvider extends Context.Service<
  VerifiedEmailProvider,
  { read(userId: string): Effect.Effect<readonly string[], IAnyError> }
>()('VerifiedEmailProvider') {}

const readBindings = Schema.decodeUnknownSync(
  Schema.Struct({ CLERK_SECRET_KEY: Schema.NonEmptyString }),
);

export const VerifiedEmailProviderLive = Layer.succeed(VerifiedEmailProvider, {
  read: userId =>
    Effect.tryPromise(async () => {
      const { env } = await import('cloudflare:workers');
      const { CLERK_SECRET_KEY: secretKey } = readBindings(env);
      const clerk = createClerkClient({ secretKey });
      const user = await clerk.users.getUser(userId);
      return user.emailAddresses
        .filter(address => address.verification?.status === 'verified')
        .map(address => address.emailAddress);
    }).pipe(
      Effect.timeout('10 seconds'),
      Effect.mapError(() => makeZerospinError('verified-emails-unavailable')),
    ),
});
