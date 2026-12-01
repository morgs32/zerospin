import { createClerkClient } from '@clerk/backend';
import { getApi } from '@zerospin/core/utils/getApi/getApi';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import { signInReturnTo } from './signInReturnTo';

export async function readReservationStatus(request: Request, id: string) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'text/plain; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
  });
  if (request.method !== 'GET') {
    headers.set('Allow', 'GET');
    return new Response(null, { status: 405, headers });
  }
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!secretKey) {
    return new Response('Shopping login unavailable.', {
      status: 503,
      headers,
    });
  }
  const clerk = createClerkClient({
    publishableKey: import.meta.env.VITE_CLERK_PUBLISHABLE_KEY,
    secretKey,
  });
  const state = await clerk.authenticateRequest(request, {
    acceptsToken: 'session_token',
  });
  for (const cookie of state.headers.getSetCookie()) {
    headers.append('Set-Cookie', cookie);
  }
  const handshake = state.headers.get('Location');
  if (state.status === 'handshake' && handshake) {
    headers.set('Location', handshake);
    return new Response(null, { status: 307, headers });
  }
  const token = await state.toAuth()?.getToken();
  if (!token) {
    if (request.headers.get('Sec-Fetch-Dest') === 'iframe') {
      return new Response('Sign in to view this reservation.', {
        status: 401,
        headers,
      });
    }
    const returnTo = signInReturnTo(new URL(request.url).pathname);
    headers.set(
      'Location',
      '/signin?redirect_url=' + encodeURIComponent(returnTo),
    );
    return new Response(null, { status: 303, headers });
  }
  const result = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* () {
        const actor = yield* getApi<GatewayApi>(
          import.meta.env.VITE_ZEROSPIN_SYSTEM_URL,
        )(api =>
          api
            .service({
              publishableKey: import.meta.env.VITE_ZEROSPIN_PUBLISHABLE_KEY,
              systemName: 'shopping',
              name: 'promotion',
              version: 1,
            })
            .admit({
              actorName: 'shopper',
              actorVersion: 1,
              credentials: { token },
            }),
        );
        return yield* actor.readResource({
          modelName: 'promotionReservation',
          id,
        });
      }),
    ),
  );
  if (Result.isFailure(result)) {
    return new Response('Reservation access unavailable.', {
      status: 503,
      headers,
    });
  }
  const row = result.success;
  if (!row) {
    return new Response('Reservation unavailable.', { status: 404, headers });
  }
  return new Response(String(row.status), { headers });
}
