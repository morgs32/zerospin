# Handoff for Media Library read URLs

**Updated** 2026-11-28

**Focus** Prototype a first-party Shopping GET that uses the existing app login. Keep Clerk in Shopping and test whether the flow works with zero new Zerospin login records. Actor HTTP handlers and the public login interface remain proposals.

## Goal

Alice uses image A as a team logo and attaches it to message M. Bob can see the team. A copied message URL works for Bob only while he can read M and M still contains A. When the team replaces A, a new GET for the old team URL must stop serving A. The message attachment can continue to work independently.

## Done

1. The URL identifies the resource use and the exact asset. The recipient’s browser supplies its own cookie. The upload and assignment rules remain in the [Media Library glossary](../glossary.md#media-library-design).
2. The interview explored a Media Library read registry, app-owned routes, Aggregate HTTP handlers, and Actor HTTP handlers. The current direction to investigate is a URL built locally from an Actor session and a GET declared on the Actor release. In the sketch, Alice calls `session.url("/messages/:messageId/attachments/:assetId", { messageId, assetId })`. Bob’s GET addresses the same Aggregate instance and Actor release with Bob’s credentials. The URL contains no Alice-specific grant.
3. The username demo already checks a stored reference and asset readiness before streaming R2 bytes. It uses a system credential and a fixed Aggregate instance. Shopping illustrates Actor selections parameterized by verified claims. Neither example establishes current-view Actor HTTP reads. [Username GET](../../examples/username/src/avatarApi.ts) · [Shopping Actor selection](../../examples/shopping/src/zerospin/services/promotion/actors/shopperActorV1.ts)
4. Bob’s first click must work from his existing app login when the Team Actor authorizes the read, even if Bob has never opened that Actor. The GET therefore cannot depend on a cookie issued by a previous Team Actor admission.

## First-party login prototype

1. Use one app-authored verifier, provisionally `shoppingLogin.authenticate(credentials)`. Shopping’s React or native callers can obtain credentials through `getCredentials()`. For HTTP, the first-party Shopping route obtains verifiable credentials from the incoming request. Zerospin resolves the addressed Actor release and invokes the verifier that release trusts. Shopping owns Clerk imports, cookie interpretation and login resumption. [Shopping verifier](../../examples/shopping/src/zerospin/verifyClerkIdentity.ts) · [Tic-Tac-Toe’s guest verifier](../../examples/tic-tac-toe/src/guestClaims.ts)
2. Trace the exact first-party host, credential transport and release call using a real Shopping resource behind an Actor selection. The Team attachment is the design scenario. A Shopping row scoped to the viewer can demonstrate the authentication and visibility checks without building a Team or Media Library domain for this prototype.
3. Exercise a copied link opened with Shopping closed. When authentication needs resuming, Shopping returns the viewer to the validated original path and the Actor checks access again. Exercise an inline GET within Shopping, plus a signed-out or differently authorized viewer requesting the same URL. Record which outcomes were verified and which still require a live provider. Use Shopping’s permitted HTTP and existing Nx checks. [Shopping verification rules](../../examples/shopping/AGENTS.md)
4. Keep the prototype free of a Zerospin-issued login cookie and durable browser login records. If the existing first-party login cannot support a required call, identify that call and the missing credential. An independent Zerospin login remains an alternative to revisit with that evidence.

### Prototype verification on 2026-11-28

1. Start with the [first-party read guide](../../docs/content/guides/authenticate.md#read-a-reservation-from-a-copied-link) and [implementation PR](https://github.com/morgs32/zerospin/pull/3).
2. Resume signed-in verification only on an authorized compatible development store behind Shopping’s configured host. Record the HTTP outcome for each viewer and the reservation ID used.

Shopping now serves `GET /reservations/<reservationId>/status` on its configured first-party host. The UI embeds that URL and exposes a copyable link. [Shopping prototype instructions](../../examples/shopping/README.md#first-party-reservation-status)

- Shopping’s Nx promotion test evaluated the current Actor selection for two verified-identity inputs against the same reservation ID. Only its owner found the row. The Workerd Service projection check exercised admission and a selected resource read on a command-created row, including refusal with invalid credentials.
- With an empty cookie jar, an HTTP document request reached the live Clerk development handshake, returned to the original Shopping path, then reached Shopping’s sign-in page with that path as its return destination. An iframe request to the same URL completed the handshake and returned 401. These checks used a sample reservation ID.
- Starting Shopping’s configured Zerospin backend returned `actor-user-projection-storage-reset-required`. Existing storage was preserved. Signed-in navigation after Clerk resumption, a successful inline read, and a second signed-in viewer’s denial on that same real reservation still need end-to-end evidence.

## Earlier alternative if Zerospin issues a login cookie

The interview established the following behavior for a separately issued cookie. These decisions apply if Zerospin takes ownership of a browser login.

5. In the proposed shared-login design, Shopping’s `ConnectedUserProvider` automatically establishes `shoppingLogin` when Clerk signs Bob in. React obtains Clerk credentials through `getCredentials()`, and the Zerospin backend verifies them before issuing the login cookie.
6. Zerospin issues one HttpOnly login cookie under the same name, with a fresh secret on each login. When Alice signs in on the shared browser, Zerospin invalidates Bob’s previous secret and issues Alice’s. If Bob’s earlier Set-Cookie response arrives last, the browser can overwrite Alice’s secret with Bob’s invalidated secret. The next authenticated attachment GET returns 401. Alice must re-establish her Zerospin login. Bob’s invalidated secret authenticates neither account.
7. Zerospin must reject a stale login request from Bob after the switch. Such a request could otherwise issue a new valid secret for Bob. The mechanism for ordering login changes remains open.
8. A bounded delay for revocation outside Shopping is acceptable. Zerospin may honor the login through the verified Clerk credential’s expiry. Extending that deadline requires a newly verified credential with a later expiry.
9. Bob can open a copied attachment link as a top-level navigation from anywhere, including when Shopping is closed. If his Zerospin login has expired, Shopping can resume his active Clerk session and return him to the original attachment URL. The Team Actor must check his current access before serving the bytes. Inline image support is required only inside Shopping, where `ConnectedUserProvider` can establish or renew the login.
10. Shopping renews its login only while a Shopping tab is visible. When a tab becomes visible again, its provider checks the last confirmed expiry and renews if due.
11. Renewal of the same active login keeps the cookie secret and extends only the server-side expiry after credential verification. Renewal sends no Set-Cookie header. The cookie’s browser lifetime must allow the server-side extension to take effect.

## Remaining

Signed-in verification of the first-party login prototype remains open. Items 1 and 2 below belong to the separate-cookie alternative. Items 3 through 5 describe the broader Media Library work.

1. **Login lifecycle.** Specify how sign-out reaches Zerospin, how the login verifier reports expiry, and how visible Shopping tabs coordinate a due renewal. Today the connected Aggregate and Service paths obtain credentials on admission. [Aggregate session](../../packages/browser/src/makeConnectedAggregateSession.ts) · [Service session](../../packages/browser/src/makeConnectedServiceSession.ts)
2. **Cookie implementation.** Identify the first-party response that sets the cookie, where Zerospin validates and invalidates the secret, and how it rejects stale login requests across tabs. Evaluate Remix’s server-side cookie helper for parsing Cookie and serializing Set-Cookie. [Remix cookie API](https://api.remix.run/api/remix/cookie/overview/)
3. **HTTP routing and authoring.** Trace a session-generated href through the first-party host to the exact Actor release and Aggregate instance. SystemWorker.fetch currently dispatches WebSocket paths, deployment verification and Cap’n Web RPC explicitly. Zerospin already uses Remix RoutePattern, createHref and createMatcher. Compare reusing those primitives with adopting Remix route maps and router.fetch. Decide independently whether Fetch Router belongs inside request dispatch and which route declaration, if any, app authors write in an Actor release’s optional http configuration. Verify parameter inference, method matching and href generation from one declaration. [SystemWorker.fetch](../../packages/system-worker/src/SystemWorker.ts) · [Existing href and matcher usage](../../packages/browser/src/sharedWorkerNames.ts) · [Remix routing guide](https://docs.remix.run/routing-and-controllers/)
4. **Current Actor-visible DB.** Identify the actual component and read boundary that can apply Bob’s verified Actor selections and the handler predicate to current committed state. Work through logo replacement, removed message access, and projection lag. Show the exact db.query calls. An unrestricted executeAggregateQuery cannot establish Bob’s visibility. Keep this question independent of cookie encoding and router syntax.
5. **Media response.** Trace the found row’s assetId to the declared Media Library release, its readiness check, and its R2 binding. The proposed avatarsV1.file(storedAssetId) would describe the response after the database read finishes. Decide how failures and cache headers preserve the copied-link behavior. Use a fresh GET after replacement and the same message link with two differently authorized viewers as acceptance examples.

## Suggested skills

1. $implement — build and verify the scoped Shopping prototype.
2. $codebase-design — compare Actor authoring and routing interfaces after tracing the runtime calls.
3. $to-spec — capture the agreed design in Linear when requested.

## Pointers

1. [Private image delivery research](../research/private-media-reads.md)
2. [MOR-520, the related username example](https://linear.app/morganatwork/issue/MOR-520/demonstrate-an-assets-service-with-avatar-photo-upload-in-the-username)
3. [Username verification handoff](MOR-520-handoff-username-avatar.md)
4. [Shared login and Actor access](../research/shared-login-and-actor-access.md) examines moving credential verification above Actor admission, including Mentor Mailbox’s separate app and ops logins.

## Open decisions

1. Can Shopping obtain and resume an eligible credential on its configured first-party host, then use it for an Actor-visible read? If a separate cookie proves necessary, how should Zerospin recognize a stale login request when sign-in or renewal overlaps an account switch?
2. Which cookie and grant lifetimes follow from that answer, and which HTTP route mechanics should be public?
3. Can the server honor current Actor selections for a GET, and which release owns each step through streaming?
