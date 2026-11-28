---
title: Authenticate and switch accounts
description: Verify credentials into actor claims, refresh tokens without changing identity, and clean up sessions on sign-out.
order: 7
---

## Prerequisites

You need an identity provider, a backend actor that verifies its credentials, and a browser session bound to that actor. This guide follows Shopping's real Clerk integration.

Shopping uses `clerkCredentialsSchema = Schema.Struct({ token: Schema.String })` and verified claims `{ userId }`. Its user Aggregate Actor returns the requested `aggregateId` after verifying the subject owns it. Zerospin provides both required fields in the Aggregate Actor claims schema. Declare only additional fields in `authentication.claimsSchema`.

## Verify on the backend

Configure **server-only** `CLERK_JWT_KEY` with your instance's PEM verification key and `CLERK_AUTHORIZED_PARTIES` with its allowed session origins. The [verification module](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/verifyClerkIdentity.ts) calls Clerk's `verifyToken`, checks the origin allowlist, and decodes the verified `sub` into a nonempty branded Clerk user ID.

The shopper actor derives claims from that verified value:

```ts title="shopperActorV1.ts — authentication"
authentication: {
  credentialsSchema: clerkCredentialsSchema,
  authenticate: ({ credentials }) =>
    verifyClerkIdentity(credentials).pipe(
      Effect.map(userId => ({ userId })),
    ),
},
```

`Effect.map` transforms the successful verified value. It cannot make an unverified browser-supplied user ID trustworthy. Keep the verification module and worker bindings out of the browser graph.

Actor selections use the derived ID; actor write guards recheck ownership against authoritative data. Authentication identifies the caller, while selections and guards decide what that caller may read and change. See [Actors and authorization](/handbook/actors-and-authorization).

## Replace placeholder authentication for a shared collection

Suppose Alice and Ben share a family slide collection. Both use the same
`aggregateId` and sign in with separate accounts. A placeholder that returns
`{ aggregateId, userId: credentials.token }` lets the browser choose both values.
`credentialsSchema` checks the shape of the token. The actor still needs to
verify who presented it and whether that person belongs to this collection.

For a small, fixed family collection, the application can keep a read-only
membership list in its server code. The strings below stand for the collection
ID and the two accounts’ verified provider subject IDs. The membership check
runs inside the Aggregate actor’s `authentication.authenticate` callback,
after token verification and before it returns claims.

```ts
const collectionMembers = new Map<string, ReadonlySet<string>>([
  ['family-slides', new Set(['user_alice', 'user_ben'])],
]);

// In the collection's Aggregate actor release:
authentication: {
  credentialsSchema: clerkCredentialsSchema,
  authenticate: ({ aggregateId, credentials }) =>
    verifyClerkIdentity(credentials).pipe(
      Effect.flatMap(userId =>
        collectionMembers.get(aggregateId)?.has(userId)
          ? Effect.succeed({ aggregateId, userId })
          : Effect.fail(sdk.makeZerospinError('collection-access-denied')),
      ),
    ),
},
```

When Ben requests `family-slides`, the verifier returns `user_ben` and the
membership check succeeds. The Gateway returns an authenticated actor on which
Ben can call `openSession`. If another signed-in user requests the same
collection, their token verifies, but their subject is absent from the set.
`authenticate` fails with `collection-access-denied`. The caller receives no
authenticated actor handle and cannot open a session to read slides or submit
edits through that request. An unknown collection ID produces the same failure.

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
determines its claims and offline eligibility. Put `SessionReady` and the app's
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

Run Shopping's current `ts`, `lint`, and `build` checks for source/build validation. For behavioral verification in your application, use contract and Workerd seams to exercise missing configuration, expired/invalid tokens, wrong authorized party, an aggregate ID inconsistent with the verified subject, and another shopper's cart. The current example does not provide a runnable authentication test suite. Shopping prohibits browser-driven verification.

For your own app, verify that switching accounts revokes the old session without remounting public UI, refreshing a token preserves the same identity, and sign-out cannot continue writes through an old view. Read [Sessions and synchronization](/handbook/sessions-and-synchronization) and [Failures and recovery](/handbook/failures-and-recovery) for interruption behavior.
