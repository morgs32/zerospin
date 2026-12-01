# Typed attachment links for Team Chatroom

**2026-11-30** · Design research

Team Chatroom currently builds an anchor and an image URL by appending filenames to a hardcoded Actor address. For a proposed System GET, the browser needs only a public path pattern and its parameter values. Zerospin already uses Remix’s `createHref` and `createMatcher` on the same pattern to construct and recognize SharedWorker names. Core also imports Remix’s matcher for Actor HTTP. [TeamFiles](../../examples/team-chatroom/src/main.tsx) · [SharedWorker names](../../packages/browser/src/sharedWorkerNames.ts) · [Actor HTTP](../../packages/core/src/actorHttp/actorHttp.ts)

## Use the same literal in both places

Proposed application code for a System GET:

```ts
// Browser-safe application module
export const teamAttachmentPath = '/teams/:teamId/files/:assetId';
```

```ts
// Inside the System declaration
http: { GET: { [teamAttachmentPath]: serveTeamAttachment } }
```

```tsx
// TeamFiles
import { createHref } from '@remix-run/route-pattern/href';
import { teamAttachmentPath } from './teamAttachmentPath';

function attachmentLink(teamId: string, assetId: string) {
  return (
    <a href={createHref(teamAttachmentPath, { teamId, assetId })}>
      Open attachment
    </a>
  );
}
```

Remix infers the required parameter names from the literal. Sharing the constant keeps a path edit local. The handler can still verify the request, address the Team instance, and call the proposed `team.queries.findMemberAttachment({ userId, assetId })`. A standalone constant can outlive its registration, so this design provides parameter checking. Proof that a running System serves the path requires a registry check or an HTTP test. [Remix route-pattern](https://docs.remix.run/route-pattern/) · [Existing request checks](../../examples/team-chatroom/src/zerospin/teamMemberV1.ts)

I checked the repository’s installed `0.22.1` with `createHref`, then passed each result through `new URL` and `createMatcher`. Team `red` and asset `sample.png` produced `/teams/red/files/sample.png`. Team `red/blue` and asset `draft #1.png` also matched their original values. A whole segment of `.` or `..` normalized away before matching. These are observations of the locked version. Use a string literal for the computed registration key to keep its type precise; this version’s parsed pattern declares `toString(): string`. [Workspace lockfile](../../pnpm-lock.yaml) · [Versioned Remix source](https://unpkg.com/@remix-run/route-pattern@0.22.1/dist/lib/route-pattern.d.ts) · [URL path parsing](https://url.spec.whatwg.org/#path-state)

## What a larger interface buys

- React Router’s `href(pattern, params)` checks the path against application route types. Its framework builds types by executing the route configuration. That extra mechanism buys an application-wide route inventory. [href](https://reactrouter.com/api/utils/href) · [Application type generation](https://reactrouter.com/explanation/type-safety) · [href type implementation](https://github.com/remix-run/react-router/blob/main/packages/react-router/lib/href.ts)
- Effect’s `HttpApiClient.urlBuilder(Api)` exposes named endpoints from a runtime HTTP declaration. A local call to `buildUrl.teams.attachment({ params: { teamId, assetId } })` returned a relative path with each value encoded. Named calls require carrying the endpoint-to-pattern mapping into the browser. Laravel Wayfinder obtains this mapping through generated TypeScript functions. [Effect URL builder](https://effect.website/docs/v4/api/effect/http-api/HttpApiClient#urlbuilder) · [Wayfinder](https://github.com/laravel/wayfinder#usage)
- Hono’s RPC client reconstructs the path from property access and interpolates parameters. Its `$path` returns a path string and `$url` returns a URL object. A caller writes the path segments and supplies the dynamic values separately. [Hono RPC paths](https://hono.dev/docs/guides/rpc#path)
