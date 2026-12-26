---
name: zerospin-react
description: >-
  Use when acquiring a managed Zerospin React session, publishing a handle,
  reading identity or live queries, changing identity, or cleaning up an owner.
metadata:
  purpose: Connect explicit initialization, typed UI context and live reads.
  type: core
  library: '@zerospin/react'
  library_version: '42.0.4'
requires:
  - '@zerospin/sdk#zerospin-parallel-models'
---

# Own managed sessions without replacing public UI

Load `@zerospin/sdk#zerospin-parallel-models` first. Model edits after seed use commands.

1. Import each pure session definition directly from its defining module. Do not
   create UI declaration modules or module-level live sessions. Keep application
   layers, worker assets and host-only wiring separate from the declaration.
2. Call `useConnectedAggregateSession(definition, options)`,
   `useConnectedServiceSession`, `useStandaloneAggregateSession`,
   `useMockAggregateSession` or `useMockServiceSession` unconditionally. Options
   omit `definition` and otherwise use the concrete browser constructor's actual
   host/instance inputs. They may be a resolver returning options or an inactive
   `null`, `undefined`, `false` or `''`. Hooks return immediately without suspension;
   acquisition starts after commit. Layers are required when execution needs
   application services; connected layers also provide PublishableKey and ZerospinApiUrl.
3. Publish the returned handle with `<SessionProvider session={handle}>`. It never
   gates or replaces its children. Keep public shells outside readiness gates;
   nest providers for coexisting definitions, including guest and account sessions.
4. Gate database readers and command controls with `<SessionReady
definition={definition} fallback={...}>`.
   The loading fallback defaults to null. The gate throws terminal errors to the nearest app error boundary. Use `useSession(definition)` inside ready content, then
   read `session.identity` and, for Aggregates, `session.aggregateId` directly.
   Use `useLiveQuery` for model reads and command functions for writes. `useSessionState(definition)`
   reads isEnabled/isReady/error outside the gate without suspension.
5. The handle exposes isEnabled, isReady, error and a ready-only session.
   Readiness can withdraw during recovery. Service readiness does not guarantee
   currency for writes. A connected hook takes its user binding from
   `ConnectedUserProvider`. Pass `auth={{ userId, getCredentials }}` for
   online use. Omit `auth` to open verified sessions offline. The app owns
   its loading shell and places it outside the provider. Call
   `clearConnectedUser()` to remove all offline references for the origin.
   `useConnectedUser()` returns `{ userId }` or `null` after the lookup.

   Standalone options may set `discardUnrestorable: true` for disposable local data.
   The worker owns one bounded destructive restoration for recognized retained-data
   failure codes and uses captured validated seeds. It preserves healthy state,
   environment/access failures, foreign identity, and a concurrent repair observed
   after reset fencing. Completion/failure uses the same managed handle; no consumer
   storage deletion, private facade access, or reset waiter is needed.

6. Changes to fixed identity, definition, layer, host inputs, seeds or
   backup path replace only the internal session generation. Do not key the app
   or public page to replace an account. Credential acquisition delegates to the
   latest committed callback. Disabling, unmount and identity replacement fence old generations
   and release interrupted startup. No application persistence/delivery waiters.
7. Pass `{ onFailure: error => notify(error.message) }` as the optional third hook
   argument for changed nonterminal failures, including startup/recovery notices.
   It observes before initialization and through recovery; successful preservation
   stays silent. The app error boundary can offer **Reload page** using `window.location.reload()`.
8. An authored query failure reaches the nearest React error boundary as its original value.
   Siblings retain their Session. Return a self-contained synchronous Effect from
   `query(db, key)`. Put changing inputs in `key`, including nullable inputs.
   Mock and standalone hooks use decoded `identity` and optional complete seeds.
   Pass `aggregateId` separately for Aggregates. Mocks need no transport. Substitute provider services through Effect layers.
9. Connected Aggregate and Service options accept `diagnostics` for optional startup spans.
   Browser connection failures emit bounded console diagnostics even when that
   option is disabled; Service diagnostics do not add a worker telemetry bridge.
   Run affected existing checks, report unexercised lifecycle behavior, and do not
   add prohibited test machinery.
