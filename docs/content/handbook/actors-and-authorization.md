---
title: Actors and authorization
description: Bind verified identity, query visibility, and command authority without trusting browser claims.
order: 5
---

## An actor is a capability

An actor release describes authentication, identity, selected resources, and exposed contracts. A shopper and a catalog reader can connect to the same marketplace service with different capabilities. A human player connects to one game aggregate. Names such as `shopper@1` identify authored actor releases, not individual users.

An actor declaration supplies `exposedModels` separately from its canonical `db` and row `selections`. Use `makeLimitedModelVersion` for only public top-level attributes, sharing descriptors with the complete server model and retaining model identity/version. Public references bind visible destination schemas; indexes use visible columns. A model without a selection exposes no existing rows. Actor releases govern visibility changes.

Each connected Actor release using `userId` claims has one projection per verified `userId` within its owning Aggregate instance or Service release. Declare a second Actor when the same user needs a differently restricted view. Write selections against `makeQueryDbVersion({ models })` and bind the projection's `userId` with Drizzle's `sql.placeholder('userId')`. An Aggregate Actor can also bind its owning `aggregateId`.

## Authenticate credentials on the server

Credentials are the input to authentication; claims are the output. Shopping receives Clerk credentials and verifies them before deriving `userId`. It does not accept a user ID supplied by a browser as proof of identity.

The app selects a user through the connected-user provider and supplies a fresh-credentials callback. A `userId` Actor returns verified claims containing that field. An Aggregate Actor with `authentication.identity` returns the full verified identity, current claims and an optional expiry. Aggregate inputs also supply the independently selected `aggregateId`.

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

Connected browser Actors require credential verification. Standalone sessions use local claims.

## Check ongoing Aggregate access

Use `sessionAccess` on an Aggregate Actor when a user can lose access while
a session is open. Declare it for that Actor in every registered release of
the Aggregate. The required `check` Effect receives the verified `userId`,
the addressed `aggregateId` and a read-only `db`. Keep membership private by
reading the owner's model directly and leaving it out of `exposedModels`.

For a Mailbox that owns one membership row per user, add this field to
`makeAggregateActorRelease`. Here `mailboxMemberV1` is the owner's model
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
3. Aggregate release guards enforce the owner policy against authoritative state.

Shopping verifies that `aggregateId` equals the authenticated Clerk subject. Personal cart and purchase commands then execute only within that user aggregate.

Declare scoped error schemas at their actual use sites: `ContractError` for contract failures, `ActorError` for actor policy, and `AggregateError` for aggregate policy. The runtime transports public failure data and recognizes it with the matching contract codecs; see [failures and recovery](/handbook/failures-and-recovery).

## Keep exact release capabilities explicit

Register the completed Actor release on its Aggregate or Service release. The
owner combines Actor grants with its declared contracts. A contract appearing
only in historical SystemSpec metadata grants no fresh invocation. Public
contracts bind the Actor’s exposed models and compatible claims. External
implementations belong in the owner’s `external` map.

An Actor and `system` can each grant the same claims-free ordinary contract.
An [Agent schedule](/reference/sdk#agent-command-schedules) requires a separate
Agent-only contract. Changing an unrelated owner
`system` or `external` grant does not change the Actor's selected session lock.

For `userId` Actors, the full claims object binds the Session and private results.
Additional fields in `authentication.claimsSchema` can inform authorization
and commands without partitioning the projection. For Aggregate Actors with
`authentication.identity`, stable identity binds private work. Only fields
referenced by selections partition the projection.

Constructors validate declarations and capture selections eagerly. Callbacks and
caller-owned codecs retain their identity. `makeSystem` validates declaration
relationships; `makeSystemSpec` projects portable metadata. Constructors do not
freeze declarations or attach `.spec` fields. `updateAggregateActorRelease` and
`updateServiceActorRelease` inherit omitted fields and merge selections and
contracts by key; supplied capability fields replace their predecessors.
Service updates also merge guards by key. Each update constructs a distinct
release. These are declaration operations and open no runtime or transaction.

Aggregate Actor updates inherit fixed captured selections. An entry reuses its
predecessor's capture when its key, query object and query database are unchanged, including when the same query object is supplied
explicitly. Contract-only updates therefore do not compile selection SQL again.
Mutating the original query options or a callback's closed-over values does not
redefine an inherited selection: supply a new `db.findMany(model, options)`
query to change it. Replacing the query database recaptures all
entries and rejects queries incompatible with that context. Standalone Actor
construction captures the supplied queries afresh; Service Actor updates still
capture their completed selections afresh.

## Provision through an owner command during authorization

For an Aggregate Actor with `authentication.identity`, `authorize` is read-only.
Provision in `initialize`, which receives the verified identity, current claims,
read-only database and `executeCommand` after authorization succeeds.
For example, two opens can submit separate commands to create a welcome
message. Give it a stable ID and check existing content in the command
transaction. An identical retry can succeed with no operations. A different
message at that ID can produce a conflict. Check `outcome.result` in
`initialize` and fail the open if provisioning failed.

For a `userId` Aggregate Actor,
`authorize({ claims, aggregateId, sessionName, db, executeCommand })`
can read owner models with `yield* db.findFirst(model, options)`, then execute
a claims-free ordinary command in the bound Aggregate release's explicit
`system` map. Pass `{ commandName, contractVersion, payload }` using that exact
grant; `executeCommand` allocates a fresh command `id`, supplies the bound Aggregate coordinates and
`kind: 'system'`, then returns
`outcome: { result: Success | Failure, finalizedAt }`. Check
`outcome.result._tag` before granting access; authorization itself returns `void`.
An Aggregate or Service Actor can pass an imported model declaration from its owning release directly to `db.findFirst`, `db.findFirstOrThrow`, or `db.findMany`. The release checks the model and supplies its committed rows, including models omitted from the Actor’s query database and `exposedModels`. The Actor’s query database supplies additional model declarations for typed relations. Authentication only verifies credentials and returns claims; it has no command
execution capability.

For create-if-absent provisioning, derive the identity from verified claims,
read first, execute the owner's creation command when absent, handle its
recognized existing-row result, and read again. The command transaction owns
uniqueness. A later authorization refusal does not undo a creation that already
committed. Keep that internal command outside the browser Actor catalogue;
creating another Actor solely to issue the command adds no authority.

Authorization runs outside the owner's execution transaction so the command can
reenter canonical execution. State-dependent command policy still belongs to
[owner guards](/handbook/contracts-and-operations#put-business-checks-at-the-right-boundary).

## Replace the session when identity changes

A live session binds one owner and identity. In React, update the managed hook's
options when the selected account/resource changes and return an inactive value
on sign-out. The hook replaces its internal generation and revokes stale
capabilities while the public provider subtree remains mounted. Refreshing the
credential callback for the same identity does not replace that generation.
Manual browser sessions retain fixed identity and must be replaced explicitly.

The [React reference](/reference/react#managed-sessions-and-stable-ui) explains initialization, explicit readiness gating, UI context, and cleanup. The [browser reference](/reference/browser#session-instance) covers manual ownership outside React.
