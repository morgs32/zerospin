---
title: Actors and authorization
description: Bind verified identity, query visibility, and command authority without trusting browser claims.
order: 5
---

## An actor is a capability

A versioned Actor grants commands on one Aggregate or Service release. Register the Actor in the release’s `actors` map. Reserve `actors.system` for trusted commands. It has its own version, selections, contracts and guards. It never authenticates or opens a Session.

For an authenticated Actor, share a pure identity declaration with the Session and the command payload.

```ts
export const chatIdentity = makeIdentity({ userId: primitives.text() });
export const moderatorIdentity = makeIdentity({
  ...chatIdentity,
  organizationId: primitives.text(),
});
```

Using `chatIdentity.userId` for the contract’s `senderUserId` binds that payload key to the verified user on both Actors. Two independently created text fields cannot establish this binding. Each protected field needs exactly one source, even after an upgrade.

Keep canonical models in `db`. Omit `session` for a direct-only Actor. Otherwise choose public models in `session.exposedModels`. Use `makeLimitedModel` to expose fewer fields while retaining the canonical model name, version and field descriptors. The browser Session definition imports the identity shape and selects models and contracts. A read-only Session still supplies `identity`. Keep authentication, authorization, initialization, guards and selection queries in server modules.

## Authenticate credentials on the server

Shopping verifies Clerk credentials on the server before deriving `userId`. Each authenticated Actor declares its own `authentication.identity` and returns `{ identity, claims, expiresAt? }`. An Aggregate also receives the requested `aggregateId` independently of those facts.

At the Gateway, the browser calls the selected Aggregate Actor in two steps:

```ts
const authenticatedActor = await gateway
  .aggregate(selection)
  .authenticate({ aggregateId, credentials });
const session = await authenticatedActor.openSession({
  sessionName,
  aggregateSessionLock,
});
```

Opening the session checks the session definition against the running Aggregate release and invokes the Actor's `authorize` policy. If the Actor declares `sessionAccess`, the Actor also checks current access for the verified user.

For an Aggregate Actor that declares `authentication.identity`,
`AggregateVersionRepo.authorizeAggregateSession` checks the verified deadline
before and after the read-only `authorize` policy. If access expires while
the policy runs, the open stops before `initialize` can provision anything.
A failed initializer prevents `openSession` from issuing a usable Session.
Concurrent opens can each run `initialize`. Their System commands need to
[handle repeated provisioning](#provision-through-an-owner-command-during-authorization).

The first `AggregateSessionApi.createWebSocketTicket()` response includes a
signed `openProof` for that identity, Aggregate instance and release, Actor,
Session lock and selected grants. The SharedWorker keeps it with the credential
provider in memory. Later HTTP batches for registration, snapshots and socket
tickets call `authenticate` again, then select the Session with
`renewSession({ sessionName, aggregateSessionLock, expectedClaims, openProof })`.
`AggregateAccessApi.renewSession` verifies the binding, validates the lock
against the running release and calls `requireSessionAccess` with the newly
authenticated claims and expiry. A Session opened with an expiry requires a
valid deadline on renewal. Once that deadline passes, repeating the same
credential cannot restore access. Renewal never calls `initialize`.

An idle Session needs no polling. When a push is ready,
`AggregateNodeSynchronization` checks the ticket deadline. If the deadline
has passed, it requests fresh credentials before sending. If expiry races
the push, `AggregateSessionChain` closes the socket with code `4001` and
reason `session-access-expired`. An idle reader gets the same challenge
before the next protected batch. The close can reveal that activity occurred.
After renewal the reader resumes from its previous checkpoint.

A challenge requires a later verified deadline for the same identity. A
repeated expired credential leaves the Node offline until a new resume
signal. A temporary outage allows a retry. In both cases the pending command
keeps its original `nodeId`, `pushIndex` and payload. A fresh admission uses
the renewed Actor claims. When automatic delivery is paused, a manual
push retries only its selected position. If replay already covers that
position, the next command stays paused.

For a Service, `ServiceAccessApi.authorize` passes the session lock, session
name and verified claims to `ServiceVersionRepo.authorizeServiceSession`.
Both families check the Actor name and version against the authenticated
selection. The resulting session capability carries only the admitted
model and contract selections. A supplied `expectedClaims` checks that the
identity still matches. It cannot replace the verified claims.

Tic-Tac-Toe authenticates a guest token and restricts the requested game to its creator. A new game has a fresh address and the same guest user.

Connected browser Actors require credential verification. Mock and standalone Sessions bind protected payload fields from explicit local identity. That identity grants no backend access.

## Check ongoing Aggregate access

Use `sessionAccess` on an Aggregate Actor when a user can lose access while
a session is open. Declare it for that Actor in every registered release of
the Aggregate. The required `check` Effect receives the verified `userId`,
the addressed `aggregateId` and a read-only `db`. Keep membership private by
reading the owner's model directly and leaving it out of the exposed `models`.

For a Mailbox that owns one membership row per user, add this field to
`makeActor`. Here `mailboxMemberV1` is the owner's model
and `Effect` comes from `effect`. Import `SessionAccessDenied` from
`@zerospin/sdk`.

```ts
sessionAccess: {
  check: Effect.fn(function* (props) {
    const { db, userId } = props;
    const member = yield* db.findFirst(mailboxMemberV1, {
      where: { userId: { eq: userId } },
    });
    if (!member) return yield* new SessionAccessDenied();
  }),
},
```

Succeed with `void` to allow this operation. Fail with
`new SessionAccessDenied()` only when the verified user has no access.
Let other failures propagate so an outage withholds the operation and
leaves pending work available for retry.

### Read membership from another Aggregate

If an Organization owns membership, declare its exact registered release
under `sessionAccess.aggregateApis`. The example uses a Mailbox row with an
`organizationId` and the Organization release's `canAccessMailbox` API.

```ts
sessionAccess: {
  aggregateApis: { organization: organizationV1 },
  check: Effect.fn(function* (props) {
    const {
      db,
      aggregateId,
      userId,
      aggregateApis: { organization },
    } = props;
    const mailbox = yield* db.findFirst(mailboxModelV1);
    if (!mailbox) return yield* new SessionAccessDenied();
    const allowed = yield* organization(mailbox.organizationId).canAccessMailbox({
      mailboxId: aggregateId,
      userId,
    });
    if (!allowed) return yield* new SessionAccessDenied();
  }),
},
```

The alias exposes the release's full typed read-only API in the same
Instance. Calling `organization(id)` and constructing the method Effect
are local. Only yielding the Effect contacts the Organization. Pass the
verified `userId` explicitly. Each call reads through the Organization's
latest finalized command captured for that read. Pending commands can
still be awaiting execution.

Before reusing a local decision, `AggregateVersionRepo` catches up through
the finalized position it captured. It tracks which local rows could
affect the check, including rows that could start matching a query. A
matching change or eviction discards the cached answer, including a denial.
A check that executes a remote read runs again at the next protected
operation because local changes cannot reveal a change in the Organization.

### Open and resume a protected session

1. `AggregateAccessApi.openSession` checks the authenticated selection and
   claims, calls `AggregateVersionRepo.authorizeAggregateSession`, then
   requires current access before issuing `AggregateSessionApi`.
2. `AggregateSessionApi.getSnapshot` checks again before opening
   `AggregateActorVersionRepo`. This prevents a retained capability from
   enrolling a user after removal. The addressed `AggregateVersionRepo`
   first catches up through a fixed finalized position. The snapshot must
   reach at least that materialized index. A lagging projection reports
   `actor-initializing`. For a protected snapshot with a `nodeId`,
   `AggregateChain.registerNode` checks current access and binds that Node
   to the Aggregate release, Actor, session and verified claims. Resume
   verifies the same binding before reading history.
3. `AggregateActorHistory.initializeCheckpoint` records the first imported
   position and `dispositionChainHash`. This checkpoint is the earliest
   replay position on every device for this user, Actor and Aggregate
   release. A later snapshot on another device cannot move it.
4. `SystemRepo` checks the user again when spending the WebSocket ticket.
   `AggregateSessionChain` checks on resume and before switching to live
   delivery. Each [snapshot, catch-up page or live batch](/handbook/selected-views)
   is fixed before its release check. A delayed result applies only to
   the same socket and attachment.

### Handle revocation and outages

An idle socket receives no immediate notification when another Aggregate
changes membership. If a phone observes denial, a laptop that stayed
offline through removal and restoration can still resume from its own
checkpoint, including selected history from the interval. Each queued
command must pass current access checks.

`AggregateChain` checks admission. Before running an uncommitted original,
`AggregateVersionRepo.finalizeCommand` checks again. An authorized attempt
can finish. An interruption before commit requires another check on recovery.
A denial at execution commits a failure with code `session-access-revoked`
and no operations. An unavailable check leaves the admitted command pending
and preserves order. After commit, recovery returns the saved `outcome`.
Replay never repeats the original external dispatch.

## Selections define the projection

An actor's selections are typed queries over its query database:

```ts
// These fields appear in Shopping's user aggregate actor declaration.
selections: {
  cart: db.findMany(cartV1),
  cartItem: db.findMany(cartItemV1),
  purchase: db.findMany(purchaseV1),
  purchaseItem: db.findMany(purchaseItemV1),
}
```

The browser receives the resulting actor projection, scoped to the authenticated user's aggregate. Read the complete [user actor](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/actors/userActorV1.ts) for its identity and authorization checks. Catalog products remain in a separate service projection.

Selections alone do not authorize commands. The admission path verifies that the aggregate belongs to the authenticated Clerk subject, and contract guards enforce state-dependent rules such as the checkout cart lock.

## Apply guards where authority lives

Use three distinct checks:

1. A contract guard validates its own command and declares expected business failures.
2. An actor's authorization and command rules restrict what the verified identity may do.
3. Actor guards check the specific granted command against authoritative state.

Shopping verifies that `aggregateId` equals the authenticated Clerk subject. Personal cart and purchase commands then execute only within that user aggregate.

Declare scoped error schemas at their actual use sites: `ContractError` for contract failures, `ActorError` for actor policy, and `AggregateError` for aggregate policy. The runtime transports public failure data and recognizes it with the matching contract codecs; see [failures and recovery](/handbook/failures-and-recovery).

## Keep exact release capabilities explicit

Register each Actor once. Its `contracts` grant exact versions from the owner’s command inventory. An authenticated Actor and `actors.system` may grant the same claims-free ordinary command. System callers supply every payload field. External implementations belong in the owner’s `external` map. An [Agent schedule](/reference/sdk#agent-command-schedules) requires a separate Agent-only command.

Give every shared read and mutation an explicit selection, including write-only models, private models and deprecated commands. Use `db.findMany(model)` for all rows. Placeholders may reference string fields from the declared identity and, for Aggregates, `aggregateId`. The query for a public model may depend on a private relation. That relation stays private.

A Session can choose any subset of active grants, including none. Each chosen command must be able to read its declared fields and mutate its exact models within the selected public models. For example, a Session can select `sendMessage` while `reportAbuse` writes a private report and remains direct-only. Registration and Session locks carry exact versions and the protected field mapping.

Use `upgradeActor` to patch `session.exposedModels`, `contracts`, `deprecated.contracts`, `selections` and `guards` by key. Moving an inherited grant to `deprecated.contracts` removes it from active grants. A command cannot appear explicitly in both maps. An explicit `null` removes a key. Removing a Session exposure leaves the Actor’s canonical query database intact.

Both families reuse an inherited capture as long as its original database models remain bound to the same declarations. An added model preserves compatible captures. Replacing a dependency requires a new selection from the chosen database. Changing closed-over values or query options after capture leaves the previous selection unchanged. `makeSystem` checks the complete composition before `makeSystemSpec` projects its portable metadata.

## Provision through an owner command during authorization

Use `authorize` for read-only checks against the declared database, verified identity and claims. Aggregate policies also receive the bound address. Put provisioning in `session.initialize`. At Aggregate open, the initializer can issue a command through `executeCommand({ commandName, contractVersion, payload })` using an exact `actors.system.contracts` grant. Check `outcome.result` before completing open.

Two concurrent opens can request the same welcome message. Give it a stable ID and check the existing content in the command transaction. An identical retry can succeed without emitting operations. Reject conflicting content and fail that open. A failed open cannot undo a command that already committed.

## Replace the session when identity changes

A live session binds one owner and identity. In React, update the managed hook's
options when the selected account/resource changes and return an inactive value
on sign-out. The hook replaces its internal generation and revokes stale
capabilities while the public provider subtree remains mounted. Refreshing the
credential callback for the same identity does not replace that generation.
Manual browser sessions retain fixed identity and must be replaced explicitly.

The [React reference](/reference/react#managed-sessions-and-stable-ui) explains initialization, explicit readiness gating, UI context, and cleanup. The [browser reference](/reference/browser#session-instance) covers manual ownership outside React.
