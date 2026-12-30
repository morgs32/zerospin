import {
  createCsrfMiddleware,
  createMiddleware,
  createStart,
} from '@tanstack/react-start';
import * as Effect from 'effect/Effect';

const reservationStatus = createMiddleware().server(
  async ({ pathname, request, next }) => {
    const match = /^\/reservations\/(prv_[A-Za-z0-9_-]+)\/status$/.exec(
      pathname,
    );
    const id = match?.[1];
    if (!id) return next();
    const { readReservationStatus } = await import('./readReservationStatus');
    try {
      return await Effect.runPromise(readReservationStatus(request, id));
    } catch {
      return new Response('Reservation access unavailable.', {
        status: 503,
        headers: { 'Cache-Control': 'private, no-store' },
      });
    }
  },
);

const developmentRoutes = createMiddleware().server(({ pathname, next }) => {
  if (!import.meta.env.DEV && /^\/__dev(?:\/|$)/.test(pathname)) {
    return new Response('Not found', {
      status: 404,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
  return next();
});

export const startInstance = createStart(() => ({
  requestMiddleware: [
    reservationStatus,
    developmentRoutes,
    createCsrfMiddleware({
      filter: context => context.handlerType === 'serverFn',
    }),
  ],
}));
