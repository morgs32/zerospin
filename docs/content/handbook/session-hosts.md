---
title: Session hosts and storage
description: Follow a session from attachment to its first view, then see how browser and Native hosts preserve pending work.
order: 15
---

## Choose the owner of a write

Two tabs can both read the last seat as available. Each tab needs a fast local
answer, but only one owner can decide which booking succeeds. A connected
session stages in the tab and sends its command through a persistent Node to
the addressed Aggregate or Service. A Standalone session gives the shared
`StandaloneAggregateNode` authority to execute. An installed iPhone System
can execute System commands directly on the device.

| Host                    | Where the caller reads                     | Where execution commits                                  |
| ----------------------- | ------------------------------------------ | -------------------------------------------------------- |
| Connected browser       | A transient tab replica                    | AggregateVersionRepo or ServiceVersionRepo               |
| Standalone browser      | A transient tab replica                    | StandaloneAggregateNode in the SharedWorker              |
| Connected Native        | A persistent Aggregate replica             | AggregateVersionRepo                                     |
| Standalone Native       | A committed snapshot after local execution | StandaloneAggregateNode in the app                       |
| Installed iPhone System | The local Aggregate's committed resources  | The installed System's local Aggregate resource database |

## Open a connected browser session

1. **Start a replica.** The browser constructor captures a pure session definition.
   `initialize()` opens the session's own SQLite replica and starts its connection.
   `acquireWorkerPort` takes a document-owned Web Lock before opening the module
   SharedWorker. The worker loads one definition and its own replay dependencies.
   The tab checks the artifact URL and compiled version before attaching.
2. **Prove the attachment.** The worker checks the requested backend and release,
   the session lock and, for an Aggregate, the requested instance ID. The lock
   names the session, Actor release and selected model and contract versions.
   `resolveAggregateNode` or `resolveServiceNode` gets credentials from this tab
   and requests a ticket. The SharedWorker checks the verified identity and
   payload bindings against the Session definition and any existing binding.
   The application selects a local account independently. Policy claims and
   access decisions stay on the backend. Discovery and journals never save
   credentials. A protected Aggregate Actor also checks
   [current access](/handbook/actors-and-authorization#check-ongoing-actor-access).
3. **Acquire storage.** The worker uses the verified identity to join a live
   Node or open its database under an exclusive lease. An online Node opening
   a socket waits for Actor readiness. A new producer has a `nodeId` before
   it has a checkpoint. A new AggregateNode sends that same ID to
   `AggregateSessionApi.getSnapshot` and in its first socket `resume`.
   Local development also checks `registerNode` against the verified development
   history. The first authenticated snapshot commits the resources,
   position and `dispositionChainHash` together. Position zero with a hash is a
   valid baseline. A missing position and hash mean initialization is incomplete.
4. **Retry pending work.** Online synchronization resumes the
   [selected command stream](/handbook/selected-views) from the Node's public
   checkpoint and private completion prefix. It can replace the producer.
   After synchronization, online attachment records an offline resume reference
   under the same login revision. `recoverAggregateTabJournal` or
   `recoverServiceTabJournal` pages a fixed list of originals from the tab.
   The verified identity, binding and current producer must match.
   `AggregateNode.accept` or `ServiceNode.accept` retains each new original and
   reuses the positions of an exact retry. `receiveCommandRows` calls
   `synchronization.push()` under the same pause rules as live handoff.
5. **Install the first view.** The tab starts the subscription with its own
   pending commands and the captured originals from earlier Sessions before
   waiting for any allocations. Even if a retry appended nothing, the first
   snapshot covers those originals. The replica checks recovered allocations
   separately from its own command rows. Only after installation commits does
   the tab remove matching journal entries. Unmatched entries stay intact.
   If installation fails or the last SharedWorker exits first, the next
   attachment can retry without another edit. A new SharedWorker rebuilds
   predictions from durable originals even if no tab has a journal entry.
   See [how a Session installs a delivery](/handbook/sessions-and-synchronization#install-a-node-view-without-duplicating-optimism).

### How the host shares a Node

A connected `routingKey` identifies the worker host for a backend request and
declaration, plus the Aggregate ID when applicable. Tabs with the same
authenticated `sessionKey` share one Node. Distinct keys need separate databases
and synchronization, even behind the same worker. The producer belongs to the
selected local account, backend, Session lock, complete verified Actor identity
and applicable Aggregate ID. When organization ID is an identity field, a member
who changes organizations gets a separate producer. Switching back restores
the original command order and admission progress. A refreshed expiry leaves this
binding intact. A changed row selection requires a checkpoint for that view.
The Node keeps its originals while rebuilding the selected resources.

The document lock lets the host recognize a disappearing tab even if it never
sends a close message. A frozen tab that still holds its lock remains a client.
Its outstanding delivery cannot stall publication to another tab. Detach
retires the subscription. Reset invalidates the delivery generation before
replacement, so a late callback cannot install a stale view or remove entries
from the new producer's journal.
The **namespace lease** keeps different executables from writing the same
database. A second build may report `node-storage-owner-busy` until the first
releases it. Disposing one session releases that facade. After the last client
leaves, the owner stops new work, drains accepted operations and closes SQLite
before releasing the lease. Failed cleanup keeps the lease and prevents a second
writer. The host can accept new clients after successful cleanup.

## Retire a denied Node

When a connected Aggregate or Service Session closes, the SharedWorker requests
a fresh ticket through the departing tab's credential provider, even
if another tab remains. The SharedWorker
[renews access](/handbook/actors-and-authorization#authenticate-credentials-on-the-server)
with its proof of open. A disappearing tab can
leave only its last proof available. Each offline disposal asks a live provider
on the same Node for a fresh check. It cannot reuse an answer from a reconnect
or an earlier disposal. Without credentials, it preserves work.
An unavailable check, credential error, HTTP failure or removed list item
preserves the Node. The next online open checks again.

A definitive denial by the Session's Actor retires the local view and pending
work for one verified identity. On a fresh open, `identifyDeniedSession`
returns only the denied author's stable identity. `makeAggregateSharedWorker`
and `makeServiceSharedWorker` combine that identity
with the selected account, backend, Session lock and applicable Aggregate ID
to find the exact `sessionKey`. A denial for one organization leaves another
organization's edits intact, even if the same member uses both.

Under the storage lock, one IndexedDB transaction checks the login revision
and the Node's storage and producer generations. It unlinks the matching
record and records pending cleanup. Repair advances the producer generation
before replacing the database and after installing the new baseline. A late
decision cannot delete the replacement.

SharedWorkers close the affected Node. Windows remove its tab journals through
the retired generation. If every Window has closed, a later open reads the
saved retirement record and finishes journal cleanup. A delayed notice cannot
remove entries for a replacement producer.

Cleanup waits for each Node's namespace lease before deleting its database
and development histories. The Aggregate storage lock excludes application
file writes during cleanup. Before production repair replaces a producer, it
also waits for application writes already running for that Node. A writer
captured before repair cannot start another write after replacement.

An interrupted deletion or failed
[application callback](/reference/browser#remove-application-files-after-actor-denial)
must finish on the next open before that storage can be used again.
Other users, Actors and sessions keep their data. A later authorized open
starts a new producer from a fresh snapshot. A device that missed the denial retains its own
`nodeId`, pending originals and ordered `pushIndex` values.

## Resume offline and reconnect

An explicit offline open needs a saved reference for the selected user and a
usable local baseline. It supplies no credential provider. Switching or clearing
the user advances the origin's login revision and clears all resume references
in the same IndexedDB transaction. Late callbacks for a previous revision
cannot publish a view. Only a definitive denial by the affected Actor's
own access check retires that local Node and its pending journal. An
unavailable check leaves work intact for the next online open.

On reconnect, `makeNodeAuthentication` races credential providers from live
online attachments. A frozen provider cannot hold up another valid response.
Only a current provider proving the same complete identity can resume this
Node. Once the socket is ready, the Node sends `nodeId`, the resource position
and hash, and `outcomeIndex`. It checks all three progress values against the
committed local state at `replay-complete` before resuming pushes.

After expiry the user can still read the cached view and stage edits. Protected
delivery and new submissions wait for renewal. A challenge retries the same
`nodeId`, `pushIndex` and bound payload. The Gateway uses the renewed claims
for fresh admission. If the reply was lost after admission, reconnect recovers
the original command and private outcome with their admitted facts intact.
Renewal skips the Session initializer. A command guard refusal rolls back that
prediction and leaves the Node available for later work.

A schema upgrade and a damaged database require different decisions.

- **Command storage.** A compatible SQL migration preserves original identity,
  encoded payload, binding, producer order, pause state and known results. The
  change and its migration record commit together under the lease, even offline.
  Unknown layouts or a prerequisite the reader cannot honor block the upgrade.
- **Read tables.** The Node can rebuild affected tables using a saved
  authenticated baseline and contiguous selected deltas through the current
  position and hash. If coverage is ambiguous, it needs a fresh snapshot.
  Otherwise it can restore confirmed rows offline, then replay unresolved
  originals once. [Storage upgrades](/reference/browser#connected-browser-storage-upgrades)
- **Recovery.** A failed transport or refused command gives no permission to
  replace local work. For eligible failures the worker pauses publication,
  obtains fresh proof and tries to repair the same producer. A replacement
  view has a new delivery generation even when `nodeId` stays the same. This
  keeps a delayed callback from undoing the repair.
  [Connected recovery](/handbook/failures-and-recovery#connected-session-recovery)

## Execute in a Standalone worker

A Standalone owner is selected by Aggregate and Actor releases, session name,
generated backup path and complete session lock. Each attachment must prove
the same Aggregate ID. Changing the lock opens a separate partition. Changing
an identity field outside the path leaves the partition intact. The tab and
SharedWorker resolve path parameters from `aggregateId` and the local identity.
Neither calls an identity provider. Each retained original keeps the binding
and completed payload from the tab that staged it.

1. `stageAggregateSessionCommand` applies the prediction in the calling tab
   and attempts a localStorage journal write before returning. If the write
   fails and the tab closes before retention, the edit can be lost.
2. The tab sends the original asynchronously. In the SharedWorker,
   `receiveCommandRows` calls `StandaloneAggregateNode.accept`, which assigns
   one `pushIndex` per original, even on retry. The tab clears the journal
   entry when it installs the allocation. Only that tab shows the prediction.
3. `drainStandaloneCommands` calls `StandaloneAggregateNode.executeNext` under
   the Node’s SQL gate. Manual execution advances one command and keeps pause
   set. `executeStandaloneCommand` evaluates the oldest pending original with
   its original sender against committed rows. `makeCommittedContractReads` keeps
   a synchronous copy because the durable SQLite connection is asynchronous.
4. The Node commits resource changes, resolution and checkpoint together.
   A declared refusal, a model conflict or an [authored evaluation
   failure](/handbook/command-lifecycle#execute-the-oldest-pending-original)
   rolls back every write in the command.
   The Node recognizes `operation-row-not-found`,
   `operation-referential-integrity-failed`, `operation-unique-conflict` and
   `operation-move-precondition-failed` as model conflicts. For example, a move
   can fail if another tab has already moved the file out of its original folder.
   The Node commits the failure with an empty delta and advances to the next
   original. A storage failure aborts the transaction and leaves the original
   pending. If updating the read copy fails after commit, the Node rebuilds it
   before the next execution.
5. Each tab undoes its predictions, installs the committed delta and matching
   resolutions, then replays its own unresolved originals in order, including
   those already retained. Readers see only the result of that transaction.
   If another tab deleted a folder, replay hides a predicted file in that
   folder or a second deletion while the original awaits execution. Only the
   live Session that staged the edit reports the final refusal, once, even
   if another tab retries delivery from the journal.

An explicit `reset()` first withdraws readiness from live replicas. They
acknowledge before reacquiring their attachments because `makeStandaloneWorkerRuntime`
serializes calls to `attach` during reset. `StandaloneAggregateNode.reset` reseeds
the partition, preserves pause and rotates `nodeId`. Each replica compares the
new attachment's `nodeId` with its installed producer before requesting coverage.
If reset rolled back, the same producer still owns the pending commands.
If reset committed, the replica discards those commands. Journal entries are
scoped to the producer and DevTools controls to the verified attachment.
See [Standalone recovery options](/reference/browser#worker-entry-and-storage).

## Run an Aggregate session in a Native app

Swift holds a lease on the storage directory. Pass `localAccountId`, the
complete expected `identity` and a separate `aggregateId` to `makeNativeSession`
along with the connection settings and credentials. On first open
`AggregateAccessApi.openSession` verifies the identity. `AggregateSessionApi.createWebSocketTicket` returns the
projection and protected field bindings.
Omit protected fields when calling `stage`. The Session fills them from the
verified identity before saving the command.

The `native_sessions` SQLite file records the first public binding and the
active pair of Node and replica files for each account, identity, address and
Session definition. This lets an offline reopen reconstruct the original
submission exactly. Credentials and renewal proofs stay in memory. Switching
accounts or changing any identity field selects a separate pair and preserves
the old queue.

Before a writable open, `preflightConnectedNativeStorage` checks the shared
Node tables, migration ledger, read baseline, selected models and replica. The
fixed Connected replica must match its declared tables and indexes, including
the lookups for selected model references. A file missing a required index
or enforcing foreign keys on projected model references fails with
`native-session-storage-reset-required` even if its version matches.
Opening the Session leaves that file intact. A changed layout requires empty
affected storage. Any reset requires separate authorization.

The connected Node opens a first authenticated snapshot or resumes its retained
checkpoint. The persistent replica supplies unresolved commands to a direct
Node subscription inside JavaScriptCore. If the app closes between Node retention
and installation, the next subscription compares each complete original
with the Node's history. `pushNow()` waits for the replica to install allocations
for the pending originals before calling `AggregateNodeSynchronization.push(true)`.
If an admission rejection blocks handoff of a later edit, the Session installs
the available evidence first, then rejects the outstanding wait. The later
edit remains in the replica.

Suspension and authentication loss detach the subscription, cancel retention
waits and stop synchronization. Late deliveries from that attachment cannot
publish. Resume verifies the same identity, reconciles the replica through a
new subscription and resumes synchronization. A credential failure or outage
preserves pending work. Confirmed access revocation retires that binding and
its queue. The old files remain on disk, outside the active binding. A later
grant requires a new producer and a fresh snapshot from
`AggregateSessionApi.getSnapshot`. Disposal drains pending callbacks and SQL
before Swift releases storage.

The Connected Native `changed()` callback signals a change without sending
resources. An application that calls `snapshot()` on each notification
explicitly reads the entire replica each time. That cost is separate from
installing incremental Node deliveries.

Pass a local `identity` and separate `aggregateId` to `makeNativeStandaloneSession`.
The Session fills protected fields from the local identity.
The host settles the persistent journal before the first snapshot. `submit`
stages, delivers and executes locally. It returns the matching final resolution
and a committed snapshot together. A local staging refusal has no final
resolution. Back up and restore the standalone Node and replica together after
disposal. Reopen them with the same identity, address and definition.

## Execute and back up an installed iPhone System

The [iPhone package](/reference/cli#package-an-iphone-system) carries trusted
executable JavaScript and its declarations. One installation owns one Aggregate
release and can open multiple Aggregate IDs. Each has its own Chain, resource
database and Archive. The host runs ordinary System-granted model operations.

1. **Inspect and reopen.** `SystemRuntime.inspect` compares the executable's
   declarations to the manifest and SystemSpec with storage and networking
   disabled. For an existing installation, `SystemRuntime.open` locks the source
   and validates initialization on an isolated copy before serving it.
2. **Execute and recover.** `createNativeSystem` drains earlier work before
   `admitDirectAggregateCommandTx` checks the release’s explicit grant and records
   `kind: 'system'` and `origin: 'system'`. `materializeCommandTx`
   commits model changes and pending publication. The host records the original
   outcome, appends evaluated history to the Archive, advances the subscriber
   and compacts the Chain. It removes pending delivery last. If interrupted
   after compaction, recovery checks progress and repeats the Archive append
   before removal.
3. **Capture.** Initialization, refresh and execution can change storage.
   `SystemStore` marks the installation for backup. `SystemRuntime.captureStorage`
   excludes concurrent writes while SQLite captures committed data. The exact
   package travels with the files. A pending revision records sequence and digest.
4. **Publish.** `SystemBackupStore` checks the bound iCloud account and expected
   revision. First publication saves the System and catalog entry together.
   A matching pending revision can recover a lost acknowledgement. After readback,
   `SystemStore` clears only the matching pending marker. Conflicting revisions
   stop publication so both copies survive.
5. **Restore.** Each missing installation is staged and opened independently.
   The host rechecks account, remote revision and local absence before moving
   the validated copy into place. An existing installation stays in place.

The installed host supplies the `System` Effect service. A command requiring an
unavailable application service can remain admitted without an `outcome`.
Initialization reports that Aggregate's recovery failure and continues with the
other IDs. A snapshot still exposes the affected Aggregate's committed resources.
