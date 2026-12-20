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
children. Mock hooks use the same definition and consumers with local claims/seeds.

Outside React, pass `{ definition, layer, ...inputs }` to the concrete browser
constructor. Await `initialize()` before using the session and `dispose()`
when its lifetime ends. The constructor starts no connection. The session exposes
`runSync` and `runPromise` for its private runtime. See
[session hosts and storage](/handbook/session-hosts) for startup, offline
identity, Standalone execution and Native lifetimes.

## Know what success means

| Boundary                     | Durable or local fact                                                                                                                            | What remains                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Local staging                | The Aggregate or Service session committed its own command, `stagingOutcome: { result, completedAt }` and optimistic model changes synchronously | Node retention, canonical admission and execution                                           |
| Node retention               | The Session installed a matching `nodeId`, `nodeIndex` and `pushIndex` for the original `sessionId` and `sessionIndex`         | AggregateChain or ServiceChain admission and canonical execution                            |
| Canonical admission          | AggregateChain or ServiceChain retained the admitted command at its assigned `aggregateIndex` or `serviceIndex`                                  | AggregateVersionRepo or ServiceVersionRepo execution                                        |
| Execution commit             | AggregateVersionRepo or ServiceVersionRepo committed model changes and complete pending publication                                              | Publication to the VersionChain and return of the original `outcome` to the admitting Chain |
| Original `outcome` retention | AggregateChain or ServiceChain retained the original `outcome: { result: Success \| Failure, finalizedAt }`                                      | Each continuation or destination command has its own later `outcome`                        |
| Selected view installation   | The session installed a coherent Node view with applicable same-ID final resolutions                                                             | The UI still interprets explicit domain progress                                            |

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
   on this attachment. The subscriber calls `AggregateNode.accept` or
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
4. **Receive the selected final.** The [Actor VersionChain](/handbook/selected-views)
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
   once in Node order. If a move now refers to a missing parent, replay rolls
   back that prediction at its savepoint. The deletion stays visible and the
   original can replay when the parent returns. If the projection transaction
   itself fails, the Node rebuilds from committed resources and originals.
   Retained finals and progress stay intact.

   Each subscriber starts with a snapshot. Later deliveries carry net changes to
   touched rows, progress and evidence for that subscriber's requests. An exact
   retry can supply allocation evidence without advancing `nodeIndex`. When
   `AggregateNode` or `ServiceNode` matches an admitted command ID to a final
   it already retained, it removes the prediction at that same `nodeIndex`.
   Other Sessions receive the shared row changes without the private resolution.
   An earlier unresolved push can keep `outcomeIndex` unchanged.
   A slow tab can receive combined changes or a fresh snapshot while other tabs
   keep moving.

Closing the page immediately after staging can still lose work. A later session
can deliver a saved journal entry through normal Node retention using the
original payload, claims, result, time and submission coordinates. Missing
coordinates can mean that a tab closed before installation. During subscribed
delivery the replica clears a matching journal entry only after it installs
the allocation, independently of execution. Recovery needs the same
authenticated identity and the same producer. Protected Aggregate commands
require [current access](/handbook/actors-and-authorization#handle-revocation-and-outages)
at admission and original execution.
Standalone journals follow the [local storage binding](/handbook/session-hosts#execute-in-a-standalone-worker).

### Read each position in its own order

| Position                           | What it measures                                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `sessionIndex`                     | A submission within one `sessionId`. Allocation and staging share a transaction.                                            |
| `nodeIndex`                        | Append order of originals and finals in a Node generation. `afterNodeIndex` is the inclusive prefix installed in a replica. |
| `pushIndex`                        | Dense order of this producer's originals. `admittedThroughPushIndex` records known admission progress.                      |
| `outcomeIndex`                     | Contiguous prefix of pushes with matching retained finals. A later final cannot bridge a gap.                               |
| `aggregateIndex` or `serviceIndex` | Authoritative resource position paired with `dispositionChainHash`. This can advance while a private resolution is missing. |

For irreversible server work, observe authoritative domain resources and their
explicit progress. See [the server and external-work guide](/guides/server-and-external-work).

Validation rehearses the bound guard, program and operation application in a
disposable SQL transaction, then rolls back all writes. Direct
`rehearse(db, tx => effect)` succeeds with `void` and takes no options bag.
Session validation substitutes disposable IDs and does not stage a command
or invoke the journal callback.

## Install a Node view without duplicating optimism

For example, AggregateNode captures a view that already includes command A.
Before that view reaches the tab, the session stages command B. Installation
replaces the session's graph with the captured graph containing A, then replays
B because the captured Node prefix does not cover it. A appears once and B
survives. Service sessions follow the same rule with `serviceIndex` as the
authoritative checkpoint position. Aggregate sessions use `aggregateIndex`.

The resource replacement, command resolutions, checkpoint and replay commit in
one synchronous transaction. A replay refusal can leave an unresolved command
without active optimistic changes. An unexpected defect rolls back installation.
Neither installation nor replay creates an admitted command or a canonical
`outcome`. The session keeps its original payload and `stagingOutcome`. Only
the current inverse operations describe how to undo an uncovered prediction.
A null inverse means no active prediction. An empty list means the program
successfully made no changes.

## Read the projection reactively

`useLiveQuery` reads the initialized replica synchronously. Put changing inputs
such as the selected resource ID in `key`. `makeLiveQuery` captures the read
dependencies and subscribes before its catch-up read so a write between render
and subscription cannot go missing. A matching committed change triggers another
read. When row details are unavailable it falls back to the tables SQLite read.

Installing a Node view compares visible rows before replacement and after local
replay. Confirming an identical prediction can leave the query untouched.
`updatedAt` measures a query refresh. It cannot establish command execution.
A missing optional row remains an ordinary result. An authored query failure
reaches the nearest React error boundary while siblings keep their session.
[Query data](/guides/query-data)

## Retain identity for the whole lifetime

Pass the stable user ID and credential callback to the connected-user provider. Aggregate sessions also supply their resource address. A new address replaces that session. A new selected user retires their predecessor’s sessions across the origin.

`dispose()` releases the facade. To clear the saved user and revoke every offline resume reference for the origin, call `clearConnectedUser()`.

A standalone session has local claims, a backup path and optional seed
resources. It executes in its own AggregateNode. Aggregate and Service Agents
run on backend Nodes. [Inspect an Agent in Studio](/guides/studio#inspect-an-agent)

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
