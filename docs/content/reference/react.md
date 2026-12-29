---
title: React reference
description: Own managed sessions with hooks, preserve public UI, and gate typed readers locally.
order: 3
---

## Public imports

```ts
import {
  useConnectedAggregateSession,
  useConnectedServiceSession,
  useStandaloneAggregateSession,
  useMockAggregateSession,
  useMockServiceSession,
  SessionProvider,
  SessionReady,
  useSession,
  useSessionState,
  ConnectedUserProvider,
  useConnectedUser,
  useLiveQuery,
  useCommandHistory,
  loadDevtools,
  ZerospinDevtoolsLoader,
} from '@zerospin/react';
```

These are exports from the [current package barrel](https://github.com/morgs32/zerospin/blob/main/packages/react/src/index.ts).
`@zerospin/sdk` supplies browser-safe declarations and synchronous command helpers.
Keep executable backend configuration and server SDK modules outside the client graph.

## Managed sessions and stable UI

Pure session definitions declare identity, models, contracts and exact revisions.
Call a concrete hook with the definition and separate host/instance options:
`useConnectedAggregateSession`, `useConnectedServiceSession`,
`useStandaloneAggregateSession`, `useMockAggregateSession` or
`useMockServiceSession`. The hook owns one managed browser-session lifetime and
returns immediately without suspending. It does not open browser resources during
render or on the server.

```tsx
import type { ReactNode } from 'react';
import {
  SessionProvider,
  SessionReady,
  useConnectedAggregateSession,
  useSession,
} from '@zerospin/react';
import { gameSessionDefinition } from './gameSessionDefinition';

interface IWorkspaceProps {
  aggregateId: string;
  children: ReactNode;
}

function GameWorkspace({ aggregateId, children }: IWorkspaceProps) {
  const session = useConnectedAggregateSession(
    gameSessionDefinition,
    {
      sharedWorkerUrl: gameWorkerUrl,
      layer: applicationLayer,
      aggregateId,
    },
    { onFailure: error => toast.error(error.message) },
  );
  return (
    <SessionProvider session={session}>
      <Header />
      <SessionReady definition={gameSessionDefinition} fallback={<Loading />}>
        {children}
      </SessionReady>
    </SessionProvider>
  );
}

function Editor() {
  const session = useSession(gameSessionDefinition);
  return <p>{session.sessionDefinition.sessionName}</p>;
}
```

The example's application imports and presentation modules are supplied by the host. There is no separate UI declaration module.
Disabling `useConnectedAggregateSession` disposes its attachment, even if a
second tab keeps the same Node open. A list change alone preserves local work.
A definitive [Actor denial](/handbook/session-hosts#retire-a-denied-node)
ends that session. `SessionReady` reports the failure to the error boundary.
After access returns, reopen the selection with a new session. Put application
file cleanup in [the Aggregate SharedWorker](/reference/browser#remove-application-files-after-actor-denial).
Before an upload, capture `getLocalStorageWriter()` from the ready
`useConnectedAggregateSession` handle's `session`. Use that writer when the
upload finishes so an old callback cannot write into a reopened mailbox.

`SessionProvider` publishes the managed handle without acquiring another lifetime
or gating its children. Public content stays mounted while initialization,
identity replacement or recovery changes the session. Nest providers for
different definitions; the nearest provider for a definition supplies its readers.

Options may also be a resolver: `() => accountId && ({ ...accountOptions })`.
`null`, `undefined`, `false` and `''` disable the session. Continue calling the hook
unconditionally; disabling revokes the old capability and releases its resources.
Changing fixed identity, definition, layer, host, seed or backup inputs
replaces the internal session without keying the application subtree.
`getCredentials` reads the latest committed callback without replacing identity.
Keep layers and definitions stable and import definitions directly from their
owning modules.

The handle exposes `isEnabled`, `isReady`, `error`, and `session`.
`session` is nonnull only while ready and retains the constructor's supplied
Effect layer service types. `useSession(definition)` derives its execution services
from the declaration; use the precise handle's ready `session` for additional
application-layer services. `useSessionState(definition)` observes readiness and the recorded error without requiring readiness. `useSession(definition)` is the
ready-only typed reader used inside `SessionReady`; hooks and state readers do
not suspend. `isReady` can return to false during recovery. A ready service may
still refuse writes with `service-session-not-current`.

`SessionReady` gates only its dependent children. Its optional `fallback` defaults
to null. A disabled session renders no ready content or fallback. It throws the recorded terminal error during render. The nearest app error boundary can offer a **Reload page** button that calls `window.location.reload()`. Reload starts normal initialization and can encounter the same failure.

Authored query failures reach the nearest React error boundary. Sibling components retain their Session. Identity replacement fences stale work, releases the old session, and creates a fresh facade. Managed acquisition and cleanup need no application-owned persistence,
delivery, Node-retention or canonical-execution waiters. Explicit authentication
revocation uses the sign-out action below before the identity provider signs out.

Pass `{ onFailure }` as the hook's third argument to receive new nonterminal
failure occurrences, including startup/recovery notices. Observation begins
before initialization and ends with the owned lifetime. Terminal errors appear
through `SessionReady`; successful preservation is silent. No subscription should
be hidden behind a readiness gate merely to display notifications.

## Error pages

`ZerospinErrorPage` displays errors without requiring a router, application
providers, or global CSS. The host supplies its recovery action.

```tsx
'use client';

import { ZerospinErrorPage } from '@zerospin/react/ZerospinErrorPage';

export default function ErrorPage(props: {
  error: Error & { digest?: string };
}) {
  const { error } = props;
  return (
    <ZerospinErrorPage
      error={error}
      retryLabel="Reload page"
      onRetry={() => window.location.reload()}
    />
  );
}
```

`defaultDetailsOpen` defaults to `false`. Pass `true` to initially expand the
diagnostic details. The page displays available backend trace and span IDs.
Those IDs do not guarantee that a provider received or indexed the trace.
The page also displays available Next.js digests and includes them in copied
diagnostics. Redacted server errors remain redacted.

Next.js `global-error.tsx` can render the same page inside its own `<html>` and
`<body>`. The error page does not read initialized-session hooks.

React Router applications can use `ZerospinRouteErrorBoundary` from
`@zerospin/react/ZerospinRouteErrorBoundary` as their route error handler.
It reads the route error, preserves the response status and payload, and
reloads the application on retry. Only this adapter requires `react-router`.

## Connected user

Mount the provider when the application knows how to open its private route:

```tsx
if (isOffline) {
  return (
    <ConnectedUserProvider>
      <Workspace />
    </ConnectedUserProvider>
  );
}
if (isCheckingAuth) return <PublicShell />;
if (!user) return <SignIn />;
return (
  <ConnectedUserProvider auth={{ userId: user.id, getCredentials }}>
    <Workspace />
  </ConnectedUserProvider>
);
```

The provider gates its children until the selected user is resolved. Inside it,
`useConnectedUser()` returns `{ userId: string }` or `null`. A completed offline
lookup returns `null` when nobody is saved. A fresh authenticated mount or a
change to `auth.userId` selects that user across the origin. The credential
callback can refresh without changing users. Omit `auth` only when the app
chooses offline use. Each verified session then opens independently.

## Sign out

Call `await clearConnectedUser()` from `@zerospin/browser/connectedUser` before
signing out of the application's identity provider. This operation also works
outside React. It removes the saved user and every resume reference on the
origin, including those for unmounted sessions. Unmounting the provider
preserves the selection. Apps can offer the same operation offline as
**Remove offline access**.

## Mock sessions

```tsx
function Story() {
  const session = useMockAggregateSession(teamSession, {
    aggregateId: 'red',
    identity: { userId: 'alice' },
    resources: fixtureResources,
    layer: storyApplicationLayer,
  });
  return (
    <SessionProvider session={session}>
      <SessionReady definition={teamSession} fallback={<Loading />}>
        <Editor />
      </SessionReady>
    </SessionProvider>
  );
}
```

Mock and connected hooks can share a Session definition. Mocks use decoded identity and optional complete resource seeds in a local
in-memory SQLite replica, without API configuration, credentials or SharedWorker.
Supply `layer` whenever authored execution requires application services. Connected
layers additionally provide `PublishableKey` and `ZerospinApiUrl`.
Both mock hooks support validation and prediction in memory. Supply `aggregateId`
separately to the Aggregate hook. Omit protected fields from each command payload.
The Session binds them from `identity`. Mocks never contact a Chain or provider.

`useLiveQuery({ session, key?, query })` returns `{ data, updatedAt }`. Put changing
inputs in `key`. An optional read succeeds with `undefined` for a missing row.

## useLiveQuery

`useLiveQuery({ session, key?, query })` reads an initialized aggregate or service projection and subscribes to relevant database changes. `query` receives the typed database and, when present, `key`. It returns a synchronous, self-contained `Effect.Effect<A, E, never>`. Use the scoped `db.findFirst`, `db.findFirstOrThrow` and `db.findMany` methods, and compose reads inside `Effect.gen`.

| Return field | Meaning                                                                                     |
| ------------ | ------------------------------------------------------------------------------------------- |
| `data`       | The query's typed result; `findFirst` may return `undefined`, while `findMany` returns rows |
| `updatedAt`  | Time of the latest successful query read, when available                                    |

Put changing query inputs in `key`. Plain arrays and records compare by
value. Each successful run replaces its dependencies with the reads it
executed, including empty results. Committed changes matching the old or
new row rerun equality-filtered reads synchronously. Ranges and relations
watch the participating models. A branch returning
`Effect.succeed([])` without executing a read watches nothing.

Call the hook inside `SessionReady` after reading its Session with `useSession(definition)`. The hook passes a null key to the callback. An uncaught typed failure or authored exception reaches the nearest React error boundary as the original value. A failed committed reread stores that value and notifies React to throw on the next render. Sibling components keep using the same Session.

[The query guide](/guides/query-data) expands this into lists, detail selection, and reactive state after writes. [The hook source](https://github.com/morgs32/zerospin/blob/main/packages/react/src/useLiveQuery.ts) documents the aggregate/service overloads.

## Session identity

Inside the matching `SessionReady`, read the Actor’s readonly identity from the ready Session.
An Aggregate Session also exposes its readonly address. The user and team IDs can differ.

```tsx
const team = useSession(teamSession);
const { userId } = team.identity;
const teamId = team.aggregateId;
```

A Service Session exposes only the identity of the Actor.

```tsx
const catalog = useSession(catalogSessionDefinition);
const shopperId = catalog.identity.userId;
```

When the account changes, the gate hides the old content until the replacement Session is ready.

The Actor verifies the connected identity. Backend policy claims and access decisions remain private. A local Session uses the identity you supply. Use `useConnectedUser` to select a route before opening its Sessions. See [authentication](/guides/authenticate).

## useCommandHistory

```tsx
const session = useSession(gameSessionDefinition);
const { data, hasOlder, loadOlder, loading, error } = useCommandHistory({
  session,
  limit: 50,
});
```

Use a connected Aggregate or Service browser Session or a Standalone Aggregate
Session. The default page size is 50. Pass an integer from 1 through 100.
The hook subscribes after commit and releases the reader on unmount or Session
replacement. Mock Sessions have no command history.

`data` lists local submissions first, followed by original executions newest
first. Use the Session pair for a stable React key and `id` for a direct command.
Call `loadOlder()` when `hasOlder && !loading`. The reader keeps a bounded
live window and expands it when you request older pages. A read error appears
in `error`. Access loss clears the private rows.

Each entry includes `commandName`, `contractVersion`, `payload`, Actor and
owner versions, available positions, `stagingOutcome` and `outcome`.
Read `outcome.phase` once the outcome is present. An admission failure exposes
`failure`. An execution exposes `finalizedAt` and either `_tag: 'Success'` with
`success` or `_tag: 'Failure'` with `failure`. See
[private command history](/handbook/sessions-and-synchronization#read-private-command-history)
for the scope and offline guarantees.

## Command helpers

The React barrel also re-exports `stageAggregateSessionCommand`, `validateAggregateSessionCommand`, `makeAggregateSessionModelId`, `stageServiceSessionCommand`, `validateServiceSessionCommand`, and `makeServiceSessionModelId`. These are ordinary functions, not React hooks. Their `{ session, contractName, payload }` inputs and `{ session, model }` ID-helper inputs are the same as the SDK/browser functions.

Read [the browser command reference](/reference/browser#stage-and-validate-commands) for the return types and completion boundaries. Aggregate and service staging and validation are synchronous. A declared refusal returns `Failure`; an unexpected defect terminates the session and can throw.

## Development tools

`<ZerospinDevtoolsLoader defaultOpen={false} />` mounts once near the application root. It loads the DevTools shell after commit and owns its cleanup. The `defaultOpen` value is captured at mount; remount to select a new initial value.

For imperative ownership, `await loadDevtools({ defaultOpen? })` returns `{ open(): Promise<void>, dispose(): void }`. The shell has its own DOM host/root and is independent of session ownership. Call `dispose` when its owner ends. Load/open can reject if its chunk or UI cannot mount; handle that rejection at your application boundary.

## Generated forms subpath

The separate `@zerospin/react/primitives` entry exports `ShapeForm`, `primitiveInputsMap`, `IShapeFormProps`, and `IPrimitiveInputProps`; import its companion `@zerospin/react/primitives.css` for styling. These tools use shape descriptors to render inputs. They are not part of the main session-hook barrel and do not stage a command automatically.

Check the [form implementation](https://github.com/morgs32/zerospin/blob/main/packages/react/src/primitives/ShapeForm.tsx) when integrating a generated form; the standard command path still validates/stages a concrete contract payload. The [write guide](/guides/write-commands) covers that boundary.
