---
title: Authenticate and switch accounts
description: Bind a verified Actor identity, refresh tokens without changing identity, and clean up sessions on sign-out.
order: 7
---

## Prerequisites

You need an identity provider, a backend actor that verifies its credentials, and a browser session bound to that actor. This guide follows Shopping's real Clerk integration.

Shopping declares `shopperIdentity` with `makeIdentity({ userId: primitives.text() })`. Each Session imports that same browser-safe declaration. Only the backend imports the credential verifier or handles policy claims.

## Verify on the backend

Configure **server-only** `CLERK_JWT_KEY` with your instance's PEM verification key and `CLERK_AUTHORIZED_PARTIES` with its allowed session origins. The [verification module](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/verifyClerkIdentity.ts) calls Clerk's `verifyToken`, checks the origin allowlist, and decodes the verified `sub` into a nonempty branded Clerk user ID.

The [User Actor](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/actors/userActorV1.ts) uses the same login as the Service Actors. It also checks the address of the requested cart.

```ts title="verifyClerkIdentity.ts"
export const shoppingLogin = {
  identity: shopperIdentity,
  credentialsSchema: clerkCredentialsSchema,
  authenticate: ({
    credentials,
  }: {
    credentials: typeof clerkCredentialsSchema.Type;
  }) =>
    verifyClerkIdentity(credentials).pipe(
      Effect.map(userId => ({ identity: { userId }, claims: {} })),
    ),
};
```

```ts title="userActorV1.ts — Actor policy"
authentication: shoppingLogin,
authorize: ({ identity, aggregateId }) =>
  identity.userId === aggregateId
    ? Effect.void
    : Effect.fail(new sdk.ActorAccessDenied()),
```

A trusted backend may supply verified facts directly. The release checks `authorize` for that call too. Keep ownership checks here so that every authenticated route enforces them. See [Actors and authorization](/handbook/actors-and-authorization).

## Replace placeholder authentication for a shared collection

Alice and Ben share one collection. They sign in with separate accounts. Reuse the verifier and check the verified subject against the requested collection. This example uses a fixed membership list on the backend.

```ts
const collectionMembers = new Map<string, ReadonlySet<string>>([
  ['family-slides', new Set(['user_alice', 'user_ben'])],
]);
```

```ts title="Collection Actor policy"
authentication: shoppingLogin,
authorize: ({ identity, aggregateId }) =>
  collectionMembers.get(aggregateId)?.has(identity.userId)
    ? Effect.void
    : Effect.fail(new sdk.ActorAccessDenied()),
```

Ben can open `family-slides`. An unknown collection or a verified subject outside the set produces `ActorAccessDenied`. For membership that can change, read current state in `authorize`. The release checks it again before each uncommitted original execution. An unavailable membership read leaves the command pending.

## Request a fresh token when the session needs credentials

Pass `auth={{ userId, getCredentials }}` to `ConnectedUserProvider`. Capture the
same identity-provider session for both its stable user ID and token callback.
A credential error reaches the requesting session's failure handler. It leaves
the saved user intact.

## Opening a private route

Shopping owns its neutral shell and connectivity policy. While online, wait
for Clerk to settle before mounting the provider. Show sign-in when Clerk
confirms there is no session. For an explicitly offline visit, serve a cached
unpersonalized shell and mount the provider with `auth` omitted.

`useConnectedUser()` returns the selected user or `null` after discovery.
Shopping supplies the selected `userId` as its personal cart's `aggregateId`.
Catalog and Promotion need no address. Each session's verified snapshot
binds the verified identity used for offline work. Put `SessionReady` and the app's
error boundary around the part of the route that actually needs that session.

## Switching accounts and removing offline access

An authenticated mount or a change of user ID selects the user across this
origin. Zerospin clears the previous user's references before opening sessions
for the new selection. An unchanged prop in a stale tab cannot reverse the
switch. Refreshing a token for the selected user preserves their sessions.

Call `await clearConnectedUser()` from `@zerospin/browser/connectedUser` to
clear the selection and all its resume references. Online, also sign out of the
identity provider. Offline, Shopping labels this action **Remove offline
access**. A later authenticated online mount can select the same user again.
Closing a tab preserves offline eligibility.

## Check the boundary

Run Shopping's current `ts`, `lint`, and `build` checks for source/build validation. For behavioral verification in your application, use contract and Workerd seams to exercise missing configuration, expired/invalid tokens, wrong authorized party, an aggregate ID inconsistent with the verified subject, and another shopper's cart. The current example does not provide a runnable authentication test suite.

For your own app, verify that switching accounts revokes the old session without remounting public UI, refreshing a token preserves the same identity, and sign-out cannot continue writes through an old view. Read [Sessions and synchronization](/handbook/sessions-and-synchronization) and [Failures and recovery](/handbook/failures-and-recovery) for interruption behavior.
