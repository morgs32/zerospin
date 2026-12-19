---
title: Actors and authorization
description: Bind verified identity, query visibility, and command authority without trusting browser claims.
order: 5
---

## An actor is a capability

An actor release describes authentication, identity, selected resources, and exposed contracts. A shopper and a catalog reader can connect to the same marketplace service with different capabilities. A human player connects to one game aggregate. Names such as `shopper@1` identify authored actor releases, not individual users.

An actor declaration supplies `exposedModels` separately from its canonical `db` and row `selections`. Use `makeLimitedModelVersion` for only public top-level attributes, sharing descriptors with the complete server model and retaining model identity/version. Public references bind visible destination schemas; indexes use visible columns. A model without a selection exposes no existing rows. Actor releases govern visibility changes.

Each connected Actor release has one projection per verified `userId` within its owning Aggregate instance or Service release. Declare a second Actor when the same user needs a differently restricted view. Write selections against `makeQueryDbVersion({ models })` and bind the projection's `userId` with Drizzle's `sql.placeholder('userId')`. An Aggregate Actor can also bind its owning `aggregateId`.

## Authenticate credentials on the server

Credentials are the input to authentication; claims are the output. Shopping receives Clerk credentials and verifies them before deriving `userId`. It does not accept a user ID supplied by a browser as proof of identity.

The app selects a user through the connected-user provider and supplies a fresh-credentials callback. The Actor returns verified claims containing `userId`. Aggregate inputs also supply the independently selected `aggregateId`.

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

Opening the session checks the session definition against the running Aggregate release and invokes the Actor's `authorize` policy. If the Actor declares `sessionAccess`, the session also needs a current grant for the verified user.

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
and `Effect` comes from `effect`.

```ts
sessionAccess: {
  check: Effect.fn(function* (props) {
    const { db, userId } = props;
    const member = yield* db.findFirst(mailboxMemberV1, {
      where: { userId: { eq: userId } },
    });
    return member?.revokedAt === null ? member.grantedAt : null;
  }),
},
```

Return a `Date` for the start of uninterrupted access or `null` to deny it.
Every supported release must return the same millisecond value throughout
that period. Preserve `grantedAt` on repeated active grants. On regrant,
choose a new value even if the command clock has not advanced. For example,
take the later of the command time and the previous `grantedAt` plus one
millisecond. This lets Zerospin detect a revoke and regrant between checks.

### Read membership from another Aggregate

If an Organization owns membership, declare its exact registered release
under `sessionAccess.aggregateApis`. The example uses a Mailbox row with an
`organizationId` and the Organization release's `mailboxAccessSince` API.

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
    if (!mailbox) return null;
    return yield* organization(mailbox.organizationId).mailboxAccessSince({
      mailboxId: aggregateId,
      userId,
    });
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
Let an unavailable read fail. Returning `null` on an outage would revoke
the grant.

### How the grant survives reconnects

`AggregateChain` keeps at most one grant per Actor name and verified
`userId` in this Aggregate instance. Three values answer different questions.

| Value         | What it establishes                                                       |
| ------------- | ------------------------------------------------------------------------- |
| `accessSince` | The application's start time for this uninterrupted period of membership. |
| `grantId`     | The identity of the grant the session and Node must present.              |
| `startedAt`   | The server-side minimum `aggregateIndex` for a snapshot or replay cursor. |

1. After `AggregateVersionRepo.authorizeAggregateSession` succeeds,
   `AggregateAccessApi.openSession` calls `readSessionGrant` for a protected
   Actor. Only a fresh open can create a grant.
2. `AggregateChain.getSessionGrant` remembers the current ID or its absence
   before it asks the addressed release to check access.
   `applySessionAccessTx` checks that ID again. A late denial cannot delete a
   newer grant. An unchanged timestamp keeps the same grant across releases.
3. On creation the Chain copies `commandProgress.finalizedThroughIndex` into
   `startedAt`. Two grants can share that floor if only the Organization
   changed. The new ID still invalidates the previous Node.
4. `AggregateSessionApi.getSnapshot` checks the published snapshot against
   the grant before returning it. A matching `expectedGrantId` and a Node ID
   allow a new producer binding. Omitting the expected grant requires an
   existing binding for that Node. A snapshot without a Node establishes
   no producer authority. Resume can only reuse a binding.

A cursor below the floor yields `session-grant-snapshot-required`. The client
gets the grant ID and the snapshot's actual index. See
[selected views and session delivery](/handbook/selected-views) for how
the projection proves that position and the Node's private progress.

### Handle revocation and outages

Zerospin checks access on entry and resume, before releasing snapshots,
replay pages and live batches, before admitting commands and again before
original execution. A check applies to one operation. That operation may
finish if access changes afterward. An idle session gets no immediate
notification from another Aggregate.

Denial or a changed timestamp invalidates the old grant, including all
undelivered data and queued writes. Reentry requires a fresh authorized
session, Node and snapshot, even if the Mailbox itself has not changed.
Scope application queues such as pending uploads to the
[connected Aggregate grant](/reference/react#managed-sessions-and-stable-ui).
During an outage Zerospin preserves the grant, withholds new sessions, data
and admission, and retries admitted commands in order.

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
owner derives ordinary support from that Actor's explicit contracts and other
Actor, Agent and `system` grants. A contract appearing only in historical
SystemSpec metadata grants no fresh invocation. Public contracts bind the Actor's
exposed model declarations and compatible claims. Actor maps accept ordinary
contracts; external implementations belong in the owner's `external` map.

Reusing the same claims-free canonical contract in an Actor, Agent and System map
is allowed. Each map grants only its own invocation path: an Actor grant alone
cannot authorize Agent or System execution. Changing an unrelated owner
`system` or `external` grant does not change the Actor's selected session lock.

The full claims object binds the authenticated session and private results. Each Actor can declare additional fields in `authentication.claimsSchema` for authorization and commands. Additional claims never partition the projection.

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

Aggregate `authorize({ claims, aggregateId, sessionName, db, executeCommand })`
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
