---
title: Actors and authorization
description: Bind verified identity, query visibility, and command authority without trusting browser claims.
order: 5
---

## An actor is a capability

A versioned Actor selects data and can grant commands on one Aggregate or Service release. Register the Actor in the release’s `actors` map. Declare trusted commands in the addressed release’s `contracts` map.

Use `makeIdentity` to declare at least one required field. Share the declaration between the authenticated Actor, its Session and any command payloads that use those fields.

```ts
export const chatIdentity = makeIdentity({ userId: primitives.text() });
export const moderatorIdentity = makeIdentity({
  ...chatIdentity,
  organizationId: primitives.text(),
});
```

Using `chatIdentity.userId` for the contract’s `senderUserId` binds that payload key to the verified user on both Actors. Two independently created text fields cannot establish this binding. Each protected field needs exactly one source, even after an upgrade.

Keep canonical models in `db`. Omit `session` and `exposedModels` for a direct-only Actor. For a browser Session, declare `exposedModels` on the authenticated Actor alongside `session: {}` or `session: { initialize }`. Use `makeLimitedModel` to expose fewer fields while retaining the canonical model name, version and field descriptors. The browser Session definition imports the identity shape and selects models and contracts. A read-only Session still supplies `identity`. Keep authentication, authorization, initialization, guards and selection queries in server modules.

## Activate an Actor from membership

Set `membership` to the name of a model owned by the Actor's Aggregate or Service release. Include the model in the Actor's `db`. Each row supplies every declared identity field from a required, same-named column. For example, Team Chatroom's Member Actor uses `membership: 'membership'` to activate each `userId` as soon as that Team grants membership, including members who have never signed in.

The owner commits membership transitions with its model changes and passes them in order to the Actor's projection. Each full identity in each owner release has one evaluation feed. Each admitted Session WebSocket registers its own demand with the Actor VersionRepo. On close, the Actor Chain retains the connection lock until the VersionRepo acknowledges withdrawal. After the Actor processes the membership withdrawal and the last connection releases its demand, the Actor keeps its committed checkpoint for reactivation. A Node-less snapshot creates no ongoing demand. Access to an Actor's protected operations still requires a verified identity and the current authorization policy.

## Activate an owner-wide Actor

Declare `ownerWide` with an `identityShape` from `makeIdentity` and its exact `identity`. The Aggregate or Service release can start this Actor when its VersionRepo opens, before anyone signs in. An Aggregate instance’s address is separate from the identity. Every instance gets its own Actor and checkpoint, even when the declared identity values match.

An owner-wide Actor needs no Session or selection model. Its activation does not grant credentials, a Session, command execution, or consumer subscription access. This activation follows the owner’s ordered evaluation feed and runs any declared activity hook.

## Schedule a command from an evaluation

Grant the exact contract in `scheduledContracts` on the Actor that owns the Member hook. Declare the grant on the Aggregate or Service release for its own `onEvaluatedCommand` hook. The owner hook runs once per evaluation on that release. Each authorized Actor hook also runs against its own view at that position.

```ts
onEvaluatedCommand: ({ command, identity, scheduleCommand }) =>
  command.commandName === 'sendMessage' && command.outcome._tag === 'Success'
    ? scheduleCommand(sendDigestV1, {
        key: `digest/${identity.userId}`,
        at: command.outcome.finalizedAt.getTime() + 600_000,
        payload: {
          recipientId: identity.userId,
          throughIndex: command.aggregateIndex,
        },
      })
    : Effect.void,
```

The deadline is an absolute time in milliseconds since the Unix epoch. An authored key is scoped to the Aggregate instance or Service across all hooks. Use distinct keys for independent work, such as `digest/team` for a Team-wide digest. A later call with the same key replaces that hook's pending schedule. Call `cancelScheduledCommand` with the same key to cancel it. The observer commits its rows, pending schedules and checkpoint together.

Set `scheduleDispatcher: 2` alongside the Team registry's `releases`. Team release 2 can offer its due schedules to `AggregateChain.admitScheduledAggregateCommand`. A Service uses `ServiceChain.admitScheduledServiceCommand`. Team issues the command under its stable Aggregate address. The Member hook identifies the recipient in the payload. During original execution, the digest contract checks that the recipient is still a Team member before recording external delivery.

If release 1 schedules Bob's digest for 10:10 and release 2 replays it with a 10:20 deadline, switching dispatchers before Chain admission selects release 2's deadline and payload. The [Chain commits the occurrence with the admitted command](/handbook/command-lifecycle#admit-a-scheduled-command). Retries and other releases preserve that admission.

## Publish to other releases

We recommend the `*Publisher` suffix for Aggregate and Service Actors that publish selections. The suffix is optional. The subscribing release must use the Actor’s exact name as its subscription key.

| Source release | Registered Actor                | Consumer     | Subscription key                       |
| -------------- | ------------------------------- | ------------ | -------------------------------------- |
| Team           | `actors.invitationPublisher`    | Users        | `subscriptions.invitationPublisher`    |
| Users          | `actors.memberProfilePublisher` | Organization | `subscriptions.memberProfilePublisher` |

Set `subscribable: true` on the Aggregate or Service Actor to [publish its selection](/reference/sdk#actor-subscriptions). The consumer pins the exact source release and Actor in the same System. A publisher has no user identity, Session or command authority and cannot be called through the direct or credential APIs.

An Aggregate publisher shares the selected rows from every instance with any subscribing Service. Check that every field on those rows can be shared before opting in.

[Team Chatroom](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection) separates three decisions.

1. Team’s `invitationPublisher@1` publishes every invitation. It has no signed-in recipient to check.
2. The authenticated `account@1` Actor on Users selects invitations addressed to the user, invitations they answered and pending offers matching one of their verified email addresses. The inbox reads this selection.
3. The [Team invitee Actor](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/actors/inviteeV1.ts) binds `userId` from verified identity. Its Session exposes no Team models. For pending email invitations, `authorize` checks Clerk and records only matching invitation IDs as private access facts. Both response guards require a pending, unexpired invitation addressed to this user ID or included in those verified IDs. If the lookup fails, the guard asks email invitees to retry and still allows matching user IDs. A stale inbox entry cannot grant membership.

In the [reverse direction](/handbook/aggregates-and-services#subscribe-to-a-service-selection), a Service publisher can expose a limited set of fields. Its selection can bind `sql.placeholder('aggregateId')` to the verified subscribing Aggregate instance. Neither direction needs a user token for background delivery.

## Authenticate credentials on the server

Shopping verifies Clerk credentials on the server before deriving `userId`. Each authenticated Actor declares its own `authentication.identity` and returns `{ identity, claims, expiresAt? }`. An Aggregate also receives the requested `aggregateId` independently of those facts.

For [direct calls with credentials](/reference/sdk#direct-commands-with-credentials),
`GatewayApi.executeAggregateActorCommand` and `GatewayApi.executeServiceActorCommand`
ask the addressed release to run `authentication.authenticate` on every invocation.
The Gateway uses only the verified identity to fill protected fields. It
discards credentials before sending the command to `AggregateChain` or
`ServiceChain`. Each Chain checks the active grant and current access before
admission. The addressed release checks access again before fresh execution.
Both credential and trusted authenticated calls retain [direct origin](/handbook/command-lifecycle#read-the-authority-of-an-admitted-command).
Neither opens a Session, runs its initializer or registers a Node.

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

Opening the session checks the session definition against the running Aggregate release and invokes the Actor's `authorize` policy.

For an Aggregate Actor that declares `authentication.identity`,
`AggregateVersionRepo.authorizeAggregateSession` checks the verified deadline
before and after the read-only `authorize` policy. If access expires while
the policy runs, the open stops before `initialize` can provision anything.
A failed initializer prevents `openSession` from issuing a usable Session.
Concurrent opens can each request the declared initializer command. It needs to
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
the push, `AggregateActorChain` closes the socket with code `4001` and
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
identity still matches. It cannot replace the verified claims. To renew a Service
Session, pass the ticket’s `openProof` and public `expectedClaims` to
`ServiceAccessApi.authorize` after authenticating again. The proof binds the
original identity and lock. Renewal checks access without running the initializer.

Ticket and snapshot responses include the verified identity, selected identity
bindings and any deadline. Policy claims and the return value of `authorize`
stay on the backend.

Tic-Tac-Toe authenticates a guest token and restricts the requested game to its creator. A new game has a fresh address and the same guest user.

Connected browser Actors require credential verification. Mock and standalone Sessions bind protected payload fields from explicit local identity. That identity grants no backend access.

## Check ongoing Actor access

Both Aggregate and Service Actors use `authorize` for fresh opens, renewals,
Node enrollment, snapshots, resume, catch-up, live delivery and fresh command
admission and original execution. The policy receives the verified `identity` and `claims`, a read-only
`db` over the Actor's declared models and any named `aggregateApis`. Only an
Aggregate Actor receives `aggregateId`. Keep membership private by leaving it
out of the Actor’s `exposedModels`.

For a Mailbox with one membership row per user, add this policy to `makeActor`.
Import `ActorAccessDenied` from `@zerospin/sdk/server`. Import `Effect` and `Schema` from `effect`.

```ts
accessSchema: Schema.Struct({ role: Schema.String }),
authorize: props => Effect.gen(function* () {
  const { db, identity } = props;
  const member = yield* db.findFirst(mailboxMemberV1, {
    where: { userId: { eq: identity.userId } },
  });
  if (!member) return yield* new ActorAccessDenied();
  return { role: member.role };
}),
```

Omit `accessSchema` for a policy that succeeds with `void`. To return private
access facts, declare their JSON fields in `accessSchema`. Use nonempty
structs and refinements with a serializable Effect schema representation. Zerospin validates
the result, including refinements, and discards extra fields before guards
run or execution records the facts. Invalid output withholds the operation
for retry. The schema is part of the Actor version even without pinned reads.
Use `upgradeActor` for a schema change. The private access facts stay out of
Session snapshots, Node submissions and public command history. Yield
`new ActorAccessDenied()` only when the verified user has no access.
Let other failures propagate so an outage withholds the operation and
leaves pending work available for retry.

### Read membership from another Aggregate

If an Organization owns membership, declare its exact registered release in
`makeActor` beside `authorize`. This Mailbox policy uses the Organization
release's `canAccessMailbox` API.

```ts
aggregateApis: { organization: organizationV1 },
authorize: props => Effect.gen(function* () {
  const { db, aggregateId, identity, aggregateApis: { organization } } = props;
  const mailbox = yield* db.findFirst(mailboxModelV1);
  if (!mailbox) return yield* new ActorAccessDenied();
  const result = yield* organization(mailbox.organizationId).canAccessMailbox({
    mailboxId: aggregateId,
    userId: identity.userId,
  });
  if (result._tag === 'Failure') {
    return yield* ensureZerospinError({
      code: 'aggregate-api-read-failed',
      error: result.failure,
    });
  }
  if (!result.success) return yield* new ActorAccessDenied();
}),
```

The alias exposes the release's full typed read-only API in the same
Instance. Calling `organization(id)` and constructing the method Effect
are local. Only yielding the Effect contacts the Organization. The Effect
yields `IResult`, so an unavailable read and an explicit policy denial are
not the same thing. Pass the
verified `userId` explicitly. Each call reads through the Organization's
latest finalized command captured for that read. Pending commands can
still be awaiting execution.

Each protected operation reads current access again. The Session lock fixes
the selected models and grants. It cannot prove continuing membership.

### Open and resume a protected session

1. `AggregateAccessApi.openSession` checks the authenticated selection and
   claims. `AggregateVersionRepo.authorizeAggregateSession` validates the lock,
   checks access and runs any initializer before `openSession` issues
   `AggregateSessionApi`.
2. `AggregateSessionApi.getSnapshot` checks access again before reading.
   Without a Node, it reads the owner selection without opening
   `AggregateActorVersionRepo`. With a Node, the check prevents a retained
   capability from enrolling a user after removal. The addressed `AggregateVersionRepo`
   first catches up through a fixed finalized position. The snapshot must
   reach at least that materialized index. A lagging projection reports
   `actor-initializing`. For a protected snapshot with a `nodeId`,
   `AggregateChain.registerNode` checks current access and binds that Node
   to the Aggregate release, Actor, session and verified claims. Resume
   verifies the same binding before reading history.
3. `AggregateActorChain.initializeCheckpoint` records the first imported
   position and `dispositionChainHash`. This checkpoint is the earliest
   replay position on every device for this user, Actor and Aggregate
   release. A later snapshot on another device cannot move it.
4. `SystemRepo` checks the user again when spending the WebSocket ticket.
   `AggregateActorChain` and `ServiceActorChain` check the addressed
   release before each replay page, before switching to live delivery
   and once per nonempty live batch. Each [snapshot, catch-up page or live batch](/handbook/selected-views)
   is fixed before its release check. A delayed result applies only to
   the same socket, attachment, lock and delivery cursors. Closing the last
   history reader during the check invalidates that batch. A subsequent
   flush can still deliver selected changes on the open Session.

### Handle revocation and outages

An idle socket receives no immediate notification when another Aggregate
changes membership. If a phone observes denial, a laptop that stayed
offline through removal and restoration can still resume from its own
checkpoint. For Actors without an activity hook, this can include selected
history from the interval. Each queued command must pass current access checks.

### Activity at each evaluated position

An Aggregate or Service Actor can declare `onEvaluatedCommand` to maintain its
own activity. Its VersionRepo applies each recorded owner evaluation before
running the Actor's local `authorize` policy against the owner rows at that
position. This policy must run synchronously and use the verified identity,
local reads and the evaluation time. An owner-wide Actor observes its own owner
under the declared identity. A membership activation does not authorize the
observer.

The hook receives `command`, `identity`, private `access`, a scoped read
`db` and the declared `operations`. The command includes failed outcomes and
commands sent by other identities. Declare ordinary models in `ownedModels`
and choose which of their operations the hook can use. Use ordinary selections
to expose chosen rows. The author decides which evaluations to keep and when to
delete them. Owner authorization and guards read only owner models.

An explicit denial skips the hook and keeps the Actor's existing rows. The
projection records the denial with the checkpoint and clears the selected view.
While access is denied, new positions carry no selected rows. Regrant publishes
the full current selection, including retained activity the author still exposes.
The [public position fields](/handbook/selected-views) remain available on resume.

Failed required reads abort the projection transaction even if authored code catches
the failure. Actor rows, selected changes and the checkpoint commit together.
A fresh Actor with a hook replays the retained VersionChain from genesis,
including an inherited branch prefix. A Session Snapshot can catch up through a
fixed history bound without enrolling a continuing feed.

### Authorizing the original command

`AggregateChain` and `ServiceChain` check access and expiry at admission.
Expiry after admission leaves the command eligible to run.
`AggregateVersionRepo.finalizeCommand` and `ServiceVersionRepo.executeCommand`
first recover any committed evaluation. For the next uncommitted original,
they call `authorize` with the admitted identity and claims. Pinned reads
finish before the synchronous write transaction starts. A grant at that
moment lets the attempt finish even if membership changes before commit.
An interruption before commit requires a fresh check. An unavailable read
holds that position and every later one pending.

An explicit `ActorAccessDenied` commits a failed `outcome` with code
`actor-access-denied` and zero operations. An Actor guard can also refuse
a command after a successful check. The release saves the access facts
even in that case. Its transaction commits any resource changes, the
checkpoint with `dispositionChainHash` and the complete evaluation pending
publication together. The VersionChain retains the evaluated command.
A retry after commit returns the saved `outcome`, including `outcome.finalizedAt`, without
checking current access again. Replay uses the recorded decision and
never repeats the original external dispatch.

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

Declare `guards` on the Actor in both families. Each guard receives
`payload`, `failures` and the Actor’s canonical read-only `db`. Aggregate
guards also receive `aggregateId`. Authenticated guards receive verified
`identity` and `claims`. Each field declared in `accessSchema` is available as
an Effect. For example, a Mailbox guard can use the role from the membership
check above.

```ts
guards: {
  deleteMessage: ({ access, failures }) => Effect.gen(function* () {
    if ((yield* access.role) !== 'admin') {
      return yield* failures.adminRequired.make({ extra: null });
    }
  }),
},
```

Declare `adminRequired` on the granted contract. A trusted caller supplies the complete payload. Shared contract guards enforce business rules using the completed payload and the contract’s declared reads.

See [how a receiving release evaluates a finalized command](/handbook/version-history#replay-a-finalized-command)
and [how to adapt the historical facts](/reference/sdk#historical-adapters) used
by its Actor guard.

Shopping verifies that `aggregateId` equals the authenticated Clerk subject. Personal cart and purchase commands then execute only within that user aggregate.

Declare scoped error schemas at their actual use sites: `ContractError` for contract failures, `ActorError` for actor policy, and `AggregateError` for aggregate policy. The runtime transports public failure data and recognizes it with the matching contract codecs; see [failures and recovery](/handbook/failures-and-recovery).

## Keep exact release capabilities explicit

Register each Actor once. Its `contracts` grant exact versions from the owner’s command inventory. An authenticated Actor and the owner release may grant the same ordinary command. The Actor binds protected payload fields from verified identity. System callers supply every payload field. External implementations belong in the owner’s `external` map.

Give every shared read and mutation an explicit selection, including write-only models, private models and deprecated commands. Use `db.findMany(model)` for all rows. Placeholders may reference string fields from the declared identity. Aggregate Actors and Service publishers can also use `aggregateId`. The query for a public model may depend on a private relation. That relation stays private.

A Session can choose any subset of active grants, including none. Each chosen command must be able to read its declared fields and mutate its exact models within the selected public models. For example, a Session can select `sendMessage` while `reportAbuse` writes a private report and remains direct-only. Registration and Session locks carry exact versions and the protected field mapping.

Use `upgradeActor` to patch `exposedModels`, `contracts`, `selections` and `guards` by key. A `null` contract entry withdraws the Actor's grant on adopting releases. The Actor keeps its historical grant, guard, identity bindings and selections for replay. Use `exposedModels: { membership: null }` to hide a model while retaining its canonical query database entry and selection. A Session with no active grants is read-only. Use `session: null` to remove the Session and its exposed models. The owning release can [end command support](/handbook/versioning-and-deployment#withdraw-an-actor-grant) explicitly and remove the Actor once none of its historical grants are needed.

Both families reuse an inherited capture as long as its original database models remain bound to the same declarations. An added model preserves compatible captures. Replacing a dependency requires a new selection from the chosen database. Changing closed-over values or query options after capture leaves the previous selection unchanged. `makeSystem` checks the complete composition before `makeSystemSpec` projects its portable metadata.

## Provision through an owner command during authorization

Use `authorize` for read-only checks against the declared database, verified identity and claims. Aggregate policies also receive the bound address. Declare one optional `session.initialize` with a versioned `command` and a read-only `payload` callback. Return `undefined` to skip initialization. Name the command for the domain action or observation, such as `createWorkspace`, not for Session startup.

After a fresh authorized open, the declaration grants that command on its exact owner release with origin `initialization` and the declaring Actor. It does not grant a direct or Session submission. The first connected snapshot includes at least the command's committed position within the authorized selection; the open need not wait for descendants. A failed initializer outcome refuses the open. Renewal does not initialize again, and reopening offline does not promise a fresh snapshot.

Two concurrent opens can request the same welcome message. Give it a stable ID and check the existing content in the command transaction. An identical retry can succeed without emitting operations. Reject conflicting content and fail that open. A failed open cannot undo a command that already committed.

## Replace the session when identity changes

A live session binds one owner and identity. In React, update the managed hook's
options when the selected account/resource changes and return an inactive value
on sign-out. The hook replaces its internal generation and revokes stale
capabilities while the public provider subtree remains mounted. Refreshing the
credential callback for the same identity does not replace that generation.
Manual browser sessions retain fixed identity and must be replaced explicitly.

The [React reference](/reference/react#managed-sessions-and-stable-ui) explains initialization, explicit readiness gating, UI context, and cleanup. The [browser reference](/reference/browser#session-instance) covers manual ownership outside React.
