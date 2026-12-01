# Handoff · A simpler API for connected browser sessions

**2026-11-26** · Design exploration using Shopping as the worked example.

## Goal

Find an API that lets Shopping reopen the right verified sessions after every tab has closed and the network is gone. Shopping should be able to supply fresh credentials online without predicting the claims its actors will return. Explore how close the caller can get to passing only `getCredentials` for authentication. An Aggregate address is a separate input when the user chooses which resource to open.

## What prompted this

Shopping currently passes the same Clerk user ID three times to open the shopper session. Two of those occurrences are inside `expectedClaims`.

```ts
aggregateId: userId,
expectedClaims: { clerkUserId, aggregateId: clerkUserId },
getCredentials,
```

The conversation produced an app-owned `selectedAccountId`, then a proposed `shoppingSessions` object with `beginLogin`, `resumeLogin`, and separate open/resume methods for Aggregate and Service sessions. Morgan found the public API scattered. Those were sketches. Revisit which choices the caller actually needs to make, including whether opening and resuming should look identical in React.

## Current behavior

1. The Shopping route gets `user.id` from Clerk and renders its local `<ZerospinSessions userId={user.id}>` component. Its `useConnectedAggregateSession` call uses `userId` as the shopper’s Aggregate address because Shopping gives each Clerk user a personal cart. Its `useConnectedServiceSession` call opens Catalog without an Aggregate address. Promotion opens later when its component mounts. The route gates rendering on Clerk, and Shopping currently lacks a cached shell for a fresh offline navigation. An end-to-end sketch must explain how the page and its local data each become available.
2. An online Aggregate open runs `authenticate({ aggregateId, credentials })`, `openSession(...)`, then `getSnapshot(...)`. The browser already stores the verified identity. Offline discovery currently requires the complete expected claims to select an eligible entry.
3. React treats credential refreshes as belonging to the same session. Today a change to Catalog’s `expectedClaims` also tells React to retire the previous account’s session. Each connected session has its own `clearAuthentication()`, and Shopping exposes Clerk’s `UserButton`. Existing IndexedDB revisions prevent a late result from restoring a revoked session identity. The app-wide active login was a separate proposal.

## Shopping component cleanup

Show the route **and** the definition of its session component in each sketch. Spell out the two hook calls that the earlier placeholder `openShoppingForCurrentClerkUser()` hid. Use a Shopping-specific name if the component still earns its place. The SDK should let each app choose the appropriate Aggregate address.

The current route works without a React `key` because switching Clerk users changes the hooks’ fixed inputs. A JSX `key={user.id}` would tell React to remount the subtree in that tab. Only the `userId` prop reaches the component, and remounting leaves the durable offline selection untouched. If the design removes `expectedClaims`, show what retires Alice’s mounted Catalog session when Bob takes over, even though Catalog’s definition is unchanged. Prefer handling that transition in the hooks if Zerospin owns the active login.

## Proposed shared IndexedDB for session discovery

**One database and one revision counter per app login scope are sufficient for Aggregate and Service discovery.** This walkthrough assumes Shopping has one active login shared across its tabs. Today `aggregateSessionDiscovery` and `serviceSessionDiscovery` open separate IndexedDB databases. Each increments its own `revision` and writes that value to the revoked identity’s `invalidatedAt` in the same transaction. [Aggregate discovery](../../packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts#L174) · [Service discovery](../../packages/browser/src/ServiceNode/serviceSessionDiscovery.ts#L170)

In the proposal, the active-login singleton holds `revision`, `loginChangedAt`, and references to the verified sessions this login can resume. Keep Aggregate and Service discovery entries in their own object stores in that database. An Aggregate reference preserves its requested `aggregateId` alongside the exact session request. The shared database lets IndexedDB commit the singleton and the relevant discovery entry in one transaction.

### Alice switches to Bob

1. **Alice is signed in.** At revision 7 the singleton references her shopper Aggregate and Catalog Service. An open for her Promotion Service reads revision 7 **before** calling `getCredentials()`. The browser is still waiting for Promotion’s first authenticated snapshot. There is no verified Promotion entry yet.
2. **Shopping starts the switch.** Before requesting Bob’s credentials, Zerospin commits revision 8, sets `loginChangedAt = 8`, and clears all of Alice’s resume references in one transaction. The singleton stays on disk even if the switch stops here. Mounted Shopping tabs retire Alice’s sessions. The same write covers sessions whose components have already unmounted.
3. **Bob opens his cart, then the network drops.** His shopper Aggregate authenticates under the new login. One transaction checks the login, records the verified Aggregate entry, and adds Bob’s cart reference. A fresh offline tab can now reopen his cart. Catalog is unavailable because this login has no Catalog reference. Alice’s late Promotion snapshot carries revision 7. The browser rejects it because `7 < loginChangedAt`, even though Promotion had no entry to revoke.
4. **Bob signs out.** Zerospin advances the revision again, records the login change, and clears Bob’s references atomically. Closing every tab and reopening offline finds a signed-out login. Pending commands stay in the Node that owns them.

### Which counters survive?

**Neither family needs a separate counter.** If every revocation ends the entire login, increment the singleton revision only on login changes. An open captures it before acquiring credentials and must match it when publishing. That design needs just the one number.

Today `session.clearAuthentication()` also supports revoking **one exact identity** while another remains usable. Keeping that behavior requires remembering _which identity_ was revoked. Consider an alternative step just before Bob signs out. Connectivity returns, and both his cart and Catalog begin opening at revision 8. Clearing only Catalog increments the singleton to 9 and stamps Catalog’s entry `invalidatedAt = 9`. It also removes Catalog’s resume reference. All three writes share one transaction. The login’s `loginChangedAt` stays 8. The late Catalog open fails, and Bob’s cart open can finish. Comparing every open to the latest singleton revision for equality would reject both. [Service isolation scenario](../../packages/browser/tests/service-public.browser.ts#L962) · [Aggregate isolation scenario](../../packages/browser/tests/aggregate-public.browser.ts#L1125)

With selective revocation, `revision` supplies the next number. `loginChangedAt` and each entry’s `invalidatedAt` record values from that same counter. A mounted session stays bound to the login under which it opened. For a new Catalog open, capture `startedAt` before requesting credentials. After the authenticated snapshot arrives, read the singleton and Catalog entry in `db.transaction(['activeLogin', 'serviceDiscovery'], 'readwrite')`. Apply this check before writing either the verified entry or its resume reference.

```ts
if (
  startedAt < login.loginChangedAt ||
  startedAt < (entry?.invalidatedAt ?? 0)
) {
  throw makeZerospinError('node-authentication-cancelled');
}
```

Keep the identity’s invalidation stamp when it becomes ineligible so a delayed open can still observe it. Offline opens also require the active login’s reference and an eligible entry. Recheck the login and identity before exposing the session to the tab. If Shopping supports independent logins in different tabs, each independent login selection needs its own scope. That choice is open below.

## Next design conversation

1. **Show two materially different caller interfaces.** Write side-by-side Shopping snippets large enough to see where credentials come from, where Shopper and Catalog mount, and what the account controls call. Include the lazy Promotion call site. One sketch should start with the existing hooks and see how much can be deleted. For each sketch, show the underlying browser calls and identify the durable fact a fresh tab reads.
2. **Walk the same sequence through both sketches.** Alice opens her cart and Catalog online, closes every tab, and reopens Shopping offline. Her cart and Catalog can reopen; a never-opened Promotion session has no local data. On reconnect, fresh credentials must match the verified identity before synchronization uses Alice’s pending commands.
3. **Interrupt an account switch halfway.** Switch to Bob, open his cart, then lose the network before his Catalog opens. Bob must never see Alice’s Catalog. Let a delayed authentication result for Alice arrive during the switch. Then sign out locally, close every tab, and revisit offline. Show which calls and durable writes prevent the old sessions from reopening, including a session whose component is unmounted.
4. **Recommend an interface.** Compare what Shopping has to know, which calls must happen in order, and what happens automatically. Explain the concrete job of each proposed public method. Bring the smallest unresolved product choice back to Morgan before writing an implementation spec.

## Open decisions

1. Does an account switch affect every Shopping tab on the origin, or can tabs select accounts independently? A single active login per browser profile was an assumption in the sketches.
2. What signal tells Zerospin that Clerk switched accounts or signed out? Closing tabs must preserve offline access. An offline tab cannot observe a remote Clerk revocation until it reconnects.
3. What does a caller supply when first opening a particular Aggregate, and what selects its address on a later visit? Check the answer against an app with several Aggregate instances as well as Shopping’s one personal cart.

## Suggested skills

1. `$rubber-duck` for the call-site walkthrough with Morgan.
2. `$codebase-design` for comparing interfaces and deciding which responsibilities earn a public method.

## Pointers

1. [Shopping authenticated route](../../examples/shopping/src/routes/_app._authenticated.tsx) · [Account controls](../../examples/shopping/src/components/Navbar.tsx) · [Promotion session](../../examples/shopping/src/components/PromotionReservationStatus.tsx)
2. [Aggregate snapshot calls](../../packages/browser/src/fetchAggregateSessionSnapshot.ts) · [React session inputs](../../packages/react/src/managedSession/sessionInputs.ts) · [Service session authentication lifecycle](../../packages/browser/src/makeConnectedServiceSession.ts)
3. [Connected identity, storage, and offline recovery](../architecture/browser/Identity.md#connected-routing-and-authenticated-storage) · [Service discovery transactions](../../packages/browser/src/ServiceNode/serviceSessionDiscovery.ts) · [Browser bootstrap workflow](../architecture/browser/bootstrapBrowserSession.md)
