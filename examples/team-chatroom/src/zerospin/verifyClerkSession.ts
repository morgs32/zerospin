import { createClerkClient } from '@clerk/backend';
import * as Schema from 'effect/Schema';

const readClerkBindings = Schema.decodeUnknownOption(
  Schema.Struct({
    VITE_CLERK_PUBLISHABLE_KEY: Schema.NonEmptyString,
    CLERK_SECRET_KEY: Schema.NonEmptyString,
    CLERK_AUTHORIZED_PARTIES: Schema.NonEmptyString,
    CLERK_JWT_KEY: Schema.optional(Schema.NonEmptyString),
  }),
);

/** Clerk selects and verifies the session for its instance, including suffixed cookies. */
export async function verifyClerkSession(request: Request) {
  if (!request.headers.has('cookie') && !request.headers.has('authorization')) {
    return;
  }

  const { env } = await import('cloudflare:workers');
  const bindings = readClerkBindings(env);
  if (bindings._tag === 'None') {
    throw new Error(
      'Configure the Team Chatroom System with its Clerk keys and allowed app origin.',
    );
  }
  const {
    VITE_CLERK_PUBLISHABLE_KEY: publishableKey,
    CLERK_SECRET_KEY: secretKey,
    CLERK_AUTHORIZED_PARTIES: origins,
    CLERK_JWT_KEY: jwtKey,
  } = bindings.value;
  const authorizedParties = origins
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean);
  if (!authorizedParties.length) {
    throw new Error('Set CLERK_AUTHORIZED_PARTIES on the Team Chatroom System.');
  }

  const clerk = createClerkClient({ publishableKey, secretKey });
  const state = await clerk.authenticateRequest(request, {
    acceptsToken: 'session_token',
    authorizedParties,
    ...(jwtKey ? { jwtKey } : {}),
  });
  if (state.isAuthenticated) return state.toAuth().userId;
}
