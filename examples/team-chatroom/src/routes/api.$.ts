import { createFileRoute } from '@tanstack/react-router';

import { handleMediaRequest } from '../server/routes.ts';

export const Route = createFileRoute('/api/$')({
  server: {
    handlers: {
      GET: ({ request }) => handleMediaRequest(request),
      POST: ({ request }) => handleMediaRequest(request),
    },
  },
});
