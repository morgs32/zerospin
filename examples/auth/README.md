# Better Auth on a Zerospin Service

Run the example from the Zerospin workspace root with the repository's Node and pnpm versions.

```sh
pnpm install --frozen-lockfile
pnpm nx test @zerospin/auth-example
pnpm nx run @zerospin/auth-example:ts
```

[The Node suite](./tests/auth.node.spec.ts) is the entry point. Each test gives Better Auth 1.7.32 a fresh [database adapter](./src/authDatabase.ts) and runs the [Auth Service](./src/authV1.ts) in disposable SQLite through `@zerospin/sdk/testing`. It uses synthetic addresses, captures verification links in memory and sends a `Request` directly to `auth.handler`. There is no listener, external mail provider or second credential store.

## Registration

1. `auth.api.signUpEmail` validates the request, looks up the normalized email and hashes the password. Verification is required, so sign-up returns no session.
2. The transaction adapter gives Better Auth provisional user and credential rows. Better Auth queues its after-hooks and verification email. Each invocation owns its own pair of rows.
3. The adapter encrypts the password verifier and awaits `api.getServiceApi(authV1).registerUser(...)`. [The command](./src/registerUserV1.ts) checks the lowercased address and creates both rows in one synchronous transaction. A conflict inserting the credential rolls back the user.
4. A successful `outcome` lets Better Auth run its queued hooks. For a confirmed `email-already-registered` refusal, the adapter runs Better Auth's callback once more with writes disabled. Better Auth replaces the pending hooks and returns its usual synthetic user. Other failures propagate. An unavailable reply never triggers a second submission.

The race test pauses both calls after their initial reads. It checks that neither provisional user is visible, then releases both calls and checks the persisted pair, public responses, after-hook and single email. The losing callback hashes the password again. The suite checks response shape and makes no timing guarantee.

## Verification and sessions

Better Auth validates the signed link, checks the password on sign-in and signs the session cookie. Request-local state ties the later write to the user or credential Better Auth read. `verifyEmail` rechecks the address against the user ID. `createSession` requires that user to be verified and the credential to belong to them. This example has one immutable credential per user and no email changes or credential rotation.

`getSession` looks up the token digest and checks expiry in Better Auth. Cookie caching and sliding refresh are disabled. Both explicit revocation and sign-out call `revokeSession`. Stock `signOut` catches database deletion errors and can clear the cookie while the session still exists. The suite checks deletion in SQLite and tries the original cookies again. It also injects a deletion error and demonstrates that the original cookie still works in that case.

## Boundaries

- The adapter implements only the operations these endpoints exercise. The `authV1` release explicitly grants `registerUser`, `verifyEmail`, `createSession` and `revokeSession` to the trusted application API used by the adapter. There is no public command endpoint, OAuth, password reset, general database transaction support or other plugin support.
- The adapter uses Better Auth's `symmetricEncrypt` on its password hash with a per-instance random secret scoped to the user ID. Session rows contain SHA-256 digests. Raw passwords, session tokens, verification links and secrets stay outside command payloads, model operations and outcomes. Better Auth logging and telemetry are disabled. The fixture discards its keys with its database. Production would need protected keys and a rotation policy. Email and profile fields remain readable in model data.
- The harness verifies local command outcomes and committed rows. It does not exercise hosted authentication, distributed admission, retained Chain history, replay, or browser cookie handling. The missing-reply test substitutes a failed command call and cannot determine whether a remote write committed.
- Mail runs after commit. An after-hook can fail after both records commit and the email hook runs. A lost reply or interruption before delivery can leave a registered user without an email. The prototype supplies no durable delivery guarantee or automatic recovery.
