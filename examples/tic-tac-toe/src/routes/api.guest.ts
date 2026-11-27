import { createFileRoute } from '@tanstack/react-router';

import { issueGuestToken } from '../guestIssuer.server';

export const Route = createFileRoute('/api/guest')({
  server: { handlers: { POST: ({ request }) => issueGuestToken(request) } },
});
