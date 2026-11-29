# React error boundaries and session recovery

An uncaught client render exception makes React remove the affected root's UI. An error boundary gives React a replacement subtree to render. Its placement determines whether the fallback occupies a widget, a route, or the whole application. A modal would require a surviving host to render it. [React error boundaries](https://react.dev/reference/react/Component#catching-rendering-errors-with-an-error-boundary)

TanStack Router provides an error component for route loading and rendering failures. A route can provide its own fallback, and the router can configure a shared default. Its reset callback retries rendering. For a failed loader, the documented retry calls `router.invalidate()` to reload the data and reset the boundary together. [TanStack Router data loading](https://tanstack.com/router/latest/docs/framework/react/guide/data-loading#handling-errors-with-routeoptionserrorcomponent)

TanStack Query provides the closest analogy to a managed session. By default, a suspense query throws during render when fetching fails and the cache has no data to show. The documented example pairs an application error boundary that renders the fallback with `QueryErrorResetBoundary`, which tells queries to try again when the user resets the boundary. [TanStack Query suspense and recovery](https://tanstack.com/query/latest/docs/framework/react/guides/suspense#resetting-error-boundaries)

## Implications for Zerospin

Let ordinary render exceptions reach the nearest application or route error boundary. A component bug does not establish that its session failed. Today's `ReadyBoundary` already rethrows ordinary errors and query errors belonging to another session. For a matching `SessionQueryError`, its `componentDidCatch` reports the failure to that session. [SessionReady](../../packages/react/src/SessionReady.tsx)

A terminal managed-session failure is a separate recovery decision. `handle.retry()` starts a fresh attempt and clears the failed snapshot. If the session provider survives a framework boundary reset, rendering its children again encounters the same failure. A local recovery view can call `handle.retry()` directly and keep siblings mounted. A route that owns all presentation can instead deliberately remount the session owner or coordinate its retry with the boundary reset. The existing React Router adapter offers a third, coarser operation explicitly labeled “Reload application.” [Managed session attempts](../../packages/react/src/managedSession/makeManagedSession.ts) · [React Router adapter](../../packages/error-boundary/src/ZerospinRouteErrorBoundary.tsx)

## Agreed behavior

After startup fails, the managed session records the terminal error. On the next render, `SessionReady` throws `handle.error`. Applications can configure the shared error page once on their router.

For a `SessionQueryError` raised during render, preserve `session.reportFailure(...)` for the matching session. Unrelated component exceptions propagate unchanged.

Remove `SessionReady.renderError`. The nearest React error boundary presents terminal failures. Keep `onFailure(error)` for nonterminal notifications such as command-refusal toasts. Offer session retry only when the managed session recognizes the failure and can safely retry the current attempt. Unknown exceptions receive no session retry action.
