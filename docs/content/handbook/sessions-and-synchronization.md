---
title: Sessions and synchronization
description: Understand session ownership and the distinct staging, persistence, admission, and execution boundaries.
order: 7
---

## One definition, independent live instances

A session definition captures the executable declarations for one view. Keep
it in its own module so the tab and worker can import it without importing
backend authorization code. Each live instance acquires its own runtime and
replica. Two sibling React owners can use the same definition independently.

In React, call a concrete managed hook such as
`useConnectedAggregateSession(gameSessionDefinition, options)`. Publish its
non-suspending handle through `SessionProvider`, then gate dependent readers and
commands with `SessionReady definition={gameSessionDefinition}`.
`useSession(gameSessionDefinition)` reads the ready session.
`useSessionState(gameSessionDefinition)` observes availability outside the gate. Hooks start after commit and own disable, replacement and disposal.
Identity changes update hook options without remounting the provider's public
children. For [mock hooks](/reference/react#mock-sessions), supply the local identity, optional seed rows and, for Aggregates, a separate `aggregateId`.

Outside React, pass `{ definition, layer, ...inputs }` to the concrete browser
constructor. Await `initialize()` before using the session and `dispose()`
when its lifetime ends. The constructor starts no connection. The session exposes
`runSync` and `runPromise` for its private runtime. See
[session hosts and storage](/handbook/session-hosts) for startup, offline
identity, Standalone execution and Native lifetimes.

## Know what success means

A successful staging call means the calling tab can read its prediction.
The tab attempts a `localStorage` journal write before returning. If that write
fails and the tab closes before the SharedWorker retains the original, the
edit can be lost. Retention gives the Node the original to execute or deliver.
It says nothing about whether the command will succeed.

The following sequence applies to connected Sessions. In [Standalone browser
Sessions](/handbook/session-hosts#execute-in-a-standalone-worker),
`StandaloneAggregateNode.executeNext` commits the result locally without a Chain.

| Boundary                     | Durable or local fact                                                                                                                                              | What remains                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Local staging                | The Aggregate or Service session committed its own command, `stagingOutcome: { result, completedAt }` and optimistic model changes synchronously                   | Node retention, canonical admission and execution                                           |
| Node retention               | The Session installed a matching `nodeId`, `nodeIndex` and `pushIndex` for the original `sessionId` and `sessionIndex`                                             | AggregateChain or ServiceChain admission and canonical execution                            |
| Canonical admission          | AggregateChain or ServiceChain retained the admitted command at its assigned `aggregateIndex` or `serviceIndex`                                                    | AggregateVersionRepo or ServiceVersionRepo execution                                        |
| Execution commit             | AggregateVersionRepo or ServiceVersionRepo committed model changes and complete pending publication                                                                | Publication to the VersionChain and return of the original `outcome` to the admitting Chain |
| Evaluated history            | AggregateVersionChain or ServiceVersionChain retained the evaluated command with `outcome._tag`, `outcome.success` or `outcome.failure`, and `outcome.finalizedAt` | Each release can record a different replay result                                           |
| Original `outcome` retention | AggregateChain or ServiceChain retained the original execution's `outcome`                                                                                         | Each continuation or destination command has its own later `outcome`                        |
| Selected view installation   | The session installed a coherent Node view with applicable same-ID final resolutions                                                                               | The UI still interprets explicit domain progress                                            |

After execution commits, publication to the VersionChain and acknowledgement
to the admitting Chain can happen in either order. Only the original execution's
`outcome` settles the admitted command there.

## Read private command history

A shared selection can show changes made by several people. To see what you
submitted, open **Command History** for the Session in DevTools or call
[`useCommandHistory`](/reference/react#usecommandhistory). **Commands** still
shows the current Session journal.

A successful stage creates one row keyed by `sessionId` and `sessionIndex`.
A failed stage creates none. The local `stagingOutcome` records the prediction.
The admitting Chain assigns `id` on first admission. The row keeps its Session
pair when the ID arrives and when another Session reads it. A direct command
has an ID and no Session pair.

| What the row shows   | What it proves                                                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `outcome: null`      | The reader has no definitive result yet. A retry or missing reply can leave the row here.                                                                     |
| `phase: 'admission'` | The Node retained a terminal refusal locally. The producer blocks further staging. There is no Chain position or finalization time.                           |
| `phase: 'execution'` | The addressed release executed the command. Read `finalizedAt` and check `_tag` for `success` or `failure`. A business decline can be a successful execution. |

Connected Sessions share [original executions](/handbook/command-lifecycle#publish-private-command-history)
across releases and devices for one System, Aggregate instance or Service,
Actor name and full verified identity. Each online read checks current access.
Other devices see finalized executions only. A local Node can supply staging
evidence while it retains the original. Offline readers can use local submissions
and the most recently cached head page. Removing offline access retires that
cache. Standalone Sessions read the local document for the attached identity.
The Standalone executor commits the original outcome with the selected final.
Open Standalone readers refresh when the local command journal changes.

### Follow new executions

Opening Command History reads a bounded page, newest first. The SharedWorker
sends `subscribeHistory` on the existing Session socket after the newest
`actorCommandIndex` on that page, or zero for an empty history. If the read
fails, the reader retries the bounded page. An execution between the read and
subscription arrives in the catch-up stream.

Tabs sharing a Node share one subscription. If a second tab finishes an older
read at 41 while the first is at 43, the SharedWorker asks for rows after 41.
Each reader skips positions it already has. The SharedWorker commits each
contiguous row to the current cache generation before notifying the tab.
A gap, interrupted cache write or reconnect resumes from applied progress.
Loading older rows uses the oldest visible position as an exclusive cursor.
A private final can arrive before the Node resolves its push. The reader keeps
the Session pair and local staging result through either arrival order.

Closing the last reader sends `unsubscribeHistory`. Selected changes and
the Node’s push results continue on the same socket. Reopening reads a fresh
page. A healthy reader needs no polling or additional WebSocket.

## Follow a connected command across tabs

1. **Stage in the originating session.** `stageAggregateSessionCommand` or
   `stageServiceSessionCommand` checks readiness, evaluates the program and
   commits the result, local position, model changes and inverse operations
   together. Read `success.stagingOutcome.result` for the typed local result.
   A refusal leaves no command or optimistic writes. Committed-table observers
   can run before the page's best-effort `localStorage` journal write. The helper
   returns after that attempt. Failed journaling or a later loss of readiness
   cannot undo the commit.
2. **Hand the original to the Node.** `makeSessionCommandHandoff` selects local
   originals that still lack Node coordinates and have yet to be submitted
   on this attachment. The outbox calls `subscriber.receive()`. On the
   SharedWorker side, `receiveCommandRows` calls `AggregateNode.accept` or
   `ServiceNode.accept`. A fresh original gets a `nodeIndex` and `pushIndex`.
   A retry of the same `sessionId` and `sessionIndex` must match the complete
   input. The transport can report an error. A successful return lets the
   Session submit the next original while the first prediction is still visible.
   Only `installAggregateNodeView` or `installServiceNodeView` records the
   allocation in the Session, together with the covering view. Installation
   can finish before the transport returns.
3. **Submit in producer order.** `AggregateNodeSynchronization` or
   `ServiceNodeSynchronization` waits for replay and sends one original at a
   time. A timeout leaves admission uncertain. The Node retries the same
   `nodeId` and `pushIndex`. The receiving Chain assigns the canonical `id`
   on first admission. `Admitted` returns that ID for a fresh push or a retry
   of the latest position. `AlreadyAdmitted` covers an earlier position without
   an ID. See [command admission and execution](/handbook/command-lifecycle).
4. **Receive the selected final.** The [Actor Chain](/handbook/selected-views)
   can deliver the selected command before the admission reply. Only the
   originating Node gets its private `pushIndex`. The Node associates the ID
   with the original and retains the final, changes to confirmed resources and
   progress in one transaction. A historical final can resolve a missing push
   without reapplying old changes. An empty delta can still resolve a command.
   A null `failure` by itself proves neither resolution nor canonical success.
5. **Refresh attached sessions.** `AggregateNode` and `ServiceNode` each keep one
   optimistic projection. After retaining an original, the Node applies its
   prediction once. To reconcile a batch of finals, it undoes predictions in
   reverse order, applies new confirmed changes and replays unresolved originals
   once in Node order. A predicted move can keep its destination ID when
   the destination leaves the selection. If the command requires that row
   through `db.findFirstOrThrow`, replay rolls back the prediction at its
   savepoint and keeps the original pending. If the projection transaction
   itself fails, the Node rebuilds from committed resources and originals.
   Retained finals and progress stay intact.

   The Node publishes the net delta across the transaction. When it matches
   an admitted command ID to a final it already retained, the Node can retire
   the prediction at the same `nodeIndex`. An earlier unresolved push can
   keep `outcomeIndex` unchanged.

Closing the page immediately after staging can still lose work. A later session
can deliver a saved journal entry through normal Node retention using the
original payload, identity bindings, result, time and submission coordinates. Missing
coordinates can mean that a tab closed before installation. During subscribed
delivery the replica clears a matching journal entry only after it installs
the allocation, independently of execution. Recovery needs the same
authenticated identity and the same producer. Authenticated Aggregate and Service commands
require [current access](/handbook/actors-and-authorization#handle-revocation-and-outages)
at admission and original execution.
Standalone journals follow the [local storage binding](/handbook/session-hosts#execute-in-a-standalone-worker).

### Read each position in its own order

| Position                           | What it measures                                                                                                             |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `sessionIndex`                     | A submission within one `sessionId`. Allocation and staging share a transaction.                                             |
| `nodeIndex`                        | Local order of originals and installs in a Node generation. `afterNodeIndex` is the inclusive prefix installed in a replica. |
| `pushIndex`                        | Dense order of this producer's originals. `admittedThroughPushIndex` records known admission progress.                       |
| `outcomeIndex`                     | Contiguous prefix of pushes with matching retained finals. A later final cannot bridge a gap.                                |
| `aggregateIndex` or `serviceIndex` | Authoritative resource position paired with `dispositionChainHash`. This can advance while a private resolution is missing.  |

For irreversible server work, observe authoritative domain resources and their
explicit progress. See [the server and external-work guide](/guides/server-and-external-work).

Validation rehearses the bound guard, program and operation application in a
disposable SQL transaction, then rolls back all writes. Direct
`rehearse(db, tx => effect)` succeeds with `void` and takes no options bag.
Session validation substitutes disposable IDs and does not stage a command
or invoke the journal callback.

### Install paged Aggregate changes

A host with authenticated resource and push reads opens
`AggregateNode.initializePagedStorage` under its Node lease. The
[storage checks](/reference/browser#connected-browser-storage-upgrades)
run before the host exposes any confirmed rows. The selected-command socket
uses its own delivery protocol and cannot supply the proof required here.

`AggregateNode.authenticated` records the latest verified identity for paged
reads and live ranges. A renewed expiry preserves the producer and its pending
commands. Each authentication invalidates reads still in flight, even when the
claims stay the same.

1. After authentication, `AggregateNode.reconcile` calls
   `readResourceChanges` with the installed index, hash and view binding.
   A fresh view starts with `afterIndex: null`. Later pages replace earlier
   values and deletions by model and resource ID. Only the last page fixes
   the checkpoint.
2. `readPushResolutions` starts after the Node's `outcomeIndex` and reads
   through that checkpoint. If publication is behind, retry after publication
   catches up. The Node verifies each original and its order even when the
   resource page is empty.
3. `installConfirmedChangesTx` rechecks the attachment, producer and installed
   base. It writes confirmed rows, the checkpoint and each original's
   execution outcome together. A crash before commit leaves the previous
   view and submissions intact. Reopening offline reads those rows and
   replays pending originals once in push order.

For a live range, `AggregateNode.receiveRange` applies the net changes only
when the installed index and hash match the start. A gap or overlap calls
for pages from the installed position. A covered range can still supply
missing private evidence. Before retaining an outcome, AggregateNode checks
the hash at each endpoint against any outcome already retained at that
position. A conflict leaves the journal and installed view unchanged.
One install advances the local delivery order once, even when the range
covers many Aggregate positions.

`AggregateNode.readSubmissions` pages through this Node's journal in descending
`pushIndex` order. An admission refusal has its own failure and no execution
time. An execution retains the assigned ID, Aggregate position, success or
failure payload and original `finalizedAt`. Replacing the view preserves every
submission. Resetting the Node database ends local retention.

## Install a Node view without duplicating optimism

Suppose A creates a draft and B edits its subject. The Session stages B
while the delivery covering A is in flight. B can reach AggregateNode before
the tab installs A. The return from submitting B leaves its prediction and
journal intact. Installing A replays B over the shared draft. When B's own
allocation arrives, the shared prediction takes over. The subject stays
visible once throughout. ServiceNode follows the same rule.

Suppose the folder belongs to someone else. Only the Aggregate Actor's
selection can check that private relationship. The Session runs the contract
guard, shared program and ordinary model constraints on its selected rows.
It preserves the original input before the program runs. Prediction and
replay skip selection queries, Actor guards, extensions and outgoing work.

When AggregateNode installs A's failed outcome, the draft disappears. B's
guard now finds no draft, so B has no visible effect. Its input and position
stay intact. If the draft becomes visible again, replay can apply B until its
own outcome arrives. Likewise, a repository transferred by a Service
extension stays visible to its previous owner until ServiceNode installs the
deletion from the committed projection.

While offline, a connected Node shares retained predictions with live tabs.
A tab reopening before owner execution sees those edits in its initial
snapshot. The Node rebuilds them from the retained originals if it restarts.

`AggregateNode.subscribe` and `ServiceNode.subscribe` capture a snapshot and
register its live tail under the same SQL gate. The snapshot includes the
visible projection, binding, delivery generation, progress and explicit
coverage for every requested original. A missing allocation means only that
the Node had no matching original at that prefix. An exact retry can supply
the original allocation in a delta without advancing `nodeIndex`.

Another tab can deliver B from the shared journal while the writing tab
waits for A's transport return. After `AggregateNode.accept` or
`ServiceNode.accept` commits B, `makeNodeSubscriptions.trackOriginal` matches
the writing Session's `sessionId`. Before projection,
`makeBrowserNodeSubscriber.trackOwnCommand` adds B to that subscription's
interests. Even if its pending delivery has already overflowed, the next
snapshot includes B's allocation. Installing B's resolution removes the
interest. A reset with `preservePending: false` clears all interests.

Each delta starts at the subscriber's installed `afterNodeIndex` and runs
through its inclusive `nodeIndex`. The Node sends one delivery at a time per
subscriber outside the gate. While one tab is busy, `coalesceNodeDeltas`
keeps the latest complete row or deletion per resource and combines matching
allocations and resolutions. The pending limit is 256 entries across rows
and command evidence. On overflow the Node drops only that tab's pending
delivery and captures a fresh snapshot when the tab can receive it. Other
tabs keep receiving deltas. Durable originals remain available for recovery.

`installAggregateNodeView` and `installServiceNodeView` perform one synchronous
transaction per delivery.

1. Check the binding, generation, checkpoint and command evidence. A gap in
   `afterNodeIndex` leaves the replica untouched and requests a fresh snapshot
   with outstanding coverage. Conflicting input, coordinates or hashes fail
   installation.
2. For a delta, undo local predictions in reverse order and apply the
   complete upserts and deletions. A snapshot replaces the projection.
   Connected staging, installation and replay permit
   [references outside the selection](/handbook/selected-views#references-in-a-partial-view)
   even when both models are exposed.
3. Merge allocations and final resolutions, advance the checkpoint and replay
   local originals in `sessionIndex` order. Connected Sessions replay only
   originals the Node has yet to cover. Standalone tabs replay every unresolved
   original of their own, including those the Node has already retained.
   Refresh their inverses while preserving the input and `stagingOutcome`.
   A replay refusal leaves the command pending with `null` inverses until
   replay can succeed. A successful replay with no writes has `[]`.

An unexpected failure rolls back the entire installation. Only a committed
installation releases retention waits and permits matching journal cleanup.
The subscriber's return lets the Node send the next delivery. Neither
installation nor replay creates an admitted command or a canonical `outcome`.

## Read the projection reactively

`useLiveQuery` reads the initialized replica synchronously. Put changing inputs
such as the selected resource ID in `key`. `makeLiveQuery` captures the read
dependencies and subscribes before its catch-up read so a write between render
and subscription cannot go missing. A matching committed change triggers another
read. When row details are unavailable it falls back to the tables SQLite read.

For an ordinary delta the installer compares only rows touched by undo, the
delta or local replay. A predicate-aware query observes the committed net
change. Undo and replay stay invisible, and installing an identical prediction
does not refresh the query. Full comparisons occur on snapshot installation.
`updatedAt` measures a query refresh. It cannot establish command execution.
A missing optional row remains an ordinary result. An authored query failure
reaches the nearest React error boundary while siblings keep their session.
[Query data](/guides/query-data)

## Retain identity for the whole lifetime

Pass the stable user ID and credential callback to the connected-user provider. Aggregate sessions also supply their resource address. A new address replaces that session. A new selected user retires their predecessor’s sessions across the origin.

`dispose()` releases the facade. To clear the saved user and revoke every offline resume reference for the origin, call `clearConnectedUser()`.

A standalone session has a local identity, an Aggregate address, a backup path and optional seed
resources. Its [StandaloneAggregateNode](/handbook/session-hosts#execute-in-a-standalone-worker)
executes commands in shared order. For example, if two tabs each increment a
paused counter from 7, each shows 8. After the first command commits, its tab
still shows 8 and the other tab replays its increment to show 9. Both show 9
after the second commit.

Backend [evaluation hooks](/handbook/actors-and-authorization#schedule-a-command-from-an-evaluation) calculate deadlines from committed owner changes. A predicted deletion in a browser
cannot suppress a reminder that the owner still needs to send.

During [connected recovery](/handbook/failures-and-recovery#connected-session-recovery),
the session withdraws readiness until it can install a usable view. A potential
loss of local work produces a nonterminal failure notice.

## Observe later failures

The session store exposes `failure` and `status` (`idle`, `initializing`,
`ready`, `disposed` or `failed`). A new failure reference marks a fresh
occurrence, even for the same message. Recognized command refusals and recovery
notices can leave the session usable. An unrecovered session failure stops
execution and publishes `failed`, the first terminal error and
`initialized: null` together. Cleanup cannot replace that error. A terminally
failed instance needs a new owner. Ordinary disposal allows reinitialization
after successful cleanup and preserves nonterminal failures.

Pass `{ onFailure }` to the managed hook to observe changed nonterminal errors
from startup through recovery. Outside React, subscribe with
`session.store.subscribe` before initialization and unsubscribe on disposal.
`SessionReady` throws the terminal error to the app error boundary. Failures
owned by the session but caught outside its execution need an explicit
`session.reportFailure({ origin: 'session', error })`.

Handle the direct `IResult` for the user's command and the notifications for
failures after that call. The [failure handbook](/handbook/failures-and-recovery)
explains the recovery choice at each boundary. The [browser reference](/reference/browser)
lists the public methods.
