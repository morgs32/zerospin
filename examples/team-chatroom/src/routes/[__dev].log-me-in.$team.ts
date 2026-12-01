import { createFileRoute } from '@tanstack/react-router';

async function signIn({
  request,
  params,
}: {
  request: Request;
  params: { team: string };
}) {
  if (!import.meta.env.DEV || process.env.NODE_ENV === 'production') {
    return new Response(null, { status: 404 });
  }
  const { developmentTeamSignIn } =
    await import('../server/developmentTeamSignIn.ts');
  return developmentTeamSignIn(request, params.team);
}

export const Route = createFileRoute('/__dev/log-me-in/$team')({
  server: { handlers: { GET: signIn, POST: signIn } },
});
