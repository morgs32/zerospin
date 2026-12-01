import { createClerkClient } from '@clerk/backend';

const origin = 'https://team-chatroom.zerospin.localhost';
const headers = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
};

export async function developmentTeamSignIn(request: Request, team: string) {
  const secretKey = process.env.CLERK_SECRET_KEY;
  const publishableKey = process.env.VITE_CLERK_PUBLISHABLE_KEY;
  if (
    process.env.NODE_ENV !== 'development' ||
    new URL(request.url).hostname !== new URL(origin).hostname ||
    !secretKey?.startsWith('sk_test_') ||
    !publishableKey?.startsWith('pk_test_') ||
    (team !== 'red' && team !== 'blue')
  ) {
    return new Response(null, { status: 404, headers });
  }

  if (request.method === 'GET') {
    const frontend = atob(publishableKey.slice(8)).replace(/\$$/, '');
    if (!/^[a-z0-9.-]+\.clerk\.accounts\.dev$/u.test(frontend)) {
      return new Response('Invalid Clerk development frontend', {
        status: 500,
        headers,
      });
    }
    return new Response(
      `<!doctype html><meta charset="utf-8"><title>Team Chatroom development sign-in</title>
<p role="status">Signing in to Team ${team}…</p>
<script crossorigin="anonymous" data-clerk-publishable-key="${publishableKey}" src="https://${frontend}/npm/@clerk/clerk-js@6/dist/clerk.browser.js"></script>
<script>
(async () => {
  const clerk = window.Clerk;
  await clerk.load();
  const response = await fetch(location.pathname, {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({currentUserId: clerk.user?.id ?? null})
  });
  if (!response.ok) throw new Error('Fixture unavailable');
  const {ticket} = await response.json();
  if (ticket) {
    if (clerk.session) { await clerk.session.end(); await clerk.setActive({session:null}); }
    const attempt = await clerk.client.signIn.create({strategy:'ticket', ticket});
    if (attempt.status !== 'complete' || !attempt.createdSessionId) throw new Error('Incomplete sign-in');
    await clerk.setActive({session:attempt.createdSessionId});
  }
  location.replace('/?team=${team}');
})().catch(() => { document.querySelector('p').textContent = 'Development sign-in failed. Reload to retry.'; });
</script>`,
      { headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } },
    );
  }

  if (
    request.method !== 'POST' ||
    request.headers.get('Origin') !== origin ||
    request.headers.get('Content-Type') !== 'application/json'
  ) {
    return new Response(null, { status: 403, headers });
  }
  const clerk = createClerkClient({ secretKey, publishableKey });
  const { data } = await clerk.users.getUserList({
    externalId: ['zerospin-team-chatroom-dev-' + team],
    limit: 2,
  });
  const fixture = data[0];
  if (
    data.length !== 1 ||
    fixture?.privateMetadata.teamChatroomFixture !== team
  ) {
    return new Response('Team fixture missing', { status: 404, headers });
  }
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== 'object' || !('currentUserId' in body)) {
    return new Response(null, { status: 400, headers });
  }
  const ticket =
    body.currentUserId === fixture.id
      ? null
      : (
          await clerk.signInTokens.createSignInToken({
            userId: fixture.id,
            expiresInSeconds: 60,
          })
        ).token;
  return Response.json({ ticket }, { headers });
}
