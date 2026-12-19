---
title: Browser Session Startup and SharedWorker Synchronization
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/aggregateSessionChain/readAggregateConnectionCapabilities.ts
    sha: 354dec68077dbf334b91b27fde33b3c94a3b4f36
    lines: 26-131
  - path: packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts
    sha: 9049c7037ae67f3d6a197116593dde0c70f807a0
    lines: 397-409
  - path: packages/browser/src/AggregateNode/attach/attach.ts
    sha: 4c6954f81baf6c15687b4397ad4519bc31c8f564
    lines: 1-91
  - path: packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts
    sha: 2d65935f0aae530dca6370a64ac08c1f07454ef1
    lines: 223-1011
  - path: packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts
    sha: efd82381004c08484867491c7deb1eab10809924
    lines: 168-196
  - path: packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts
    sha: 029f21c2404c7d07515cc02da74727a6898f7ac5
    lines: 313-567
  - path: packages/browser/src/createAggregateSessionWebSocketTicket.ts
    sha: e2b62c64a0d0f536c4fc2176786c2f8a5b3b887e
    lines: 1-103
  - path: packages/system-worker/src/AggregateSessionApi/createWebSocketTicket/createWebSocketTicket.ts
    sha: 476281c38b7637a6b9c97e743939113815ab6e4e
    lines: 1-80
  - path: packages/core/src/aggregateSession/AggregateSocketProtocolSchema.ts
    sha: 71f7188ebe98c0ebb10ff0920747c109ae24e4ec
    lines: 1-84
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/onMessage.ts
    sha: 1ba57dba2de1da9a0f36c211cd036f7355e833d0
    lines: 1-131
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts
    sha: 6df3bb0da8cebd377e3248869db2070212625734
    lines: 1-264
  - path: packages/system-worker/src/aggregateSessionChain/getBrowserCommands/getBrowserCommands.ts
    sha: 1f2c5669a16d3ac913e19d0cb9e75d3557d01c86
    lines: 95-110
  - path: packages/core/src/AggregateNode/AggregateNode.ts
    sha: 78536686f3f4749b0bfa40da14069813cfd31e90
    lines: 487-726
  - path: packages/system-worker/src/aggregateSessionChain/AggregateSessionChain.ts
    sha: f5b7afe988761d426dcec6640f1db7c2e200a914
    lines: 1-276
  - path: packages/browser/src/ServiceNode/makeConnectedServiceConnection.ts
    sha: 20637e42c633203acbd4d0d91f608a910462d000
    lines: 1-533
  - path: packages/browser/src/AggregateNode/subscribe/subscribe.ts
    sha: 2786392aa8bef4387bc5d90cc4dc3aee90e6127a
    lines: 1-70
  - path: packages/browser/src/sessionReplica/openAggregateSessionReplica.ts
    sha: a31d782e9713d2ab9eab49f5107d4dac00069b14
    lines: 1-211
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSocketCommand.ts
    sha: 172f7d57e57db5b94e9e036f45fcc3e31ce045b8
    lines: 1-104
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts
    sha: a07d6153b8682aca8bf87395144ebc094f9520ab
    lines: 34-51
  - path: packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts
    sha: 8dd9752e2283de98b28b1e7b8363ff3fea133b65
    lines: 258-547
  - path: packages/browser/src/Node/makeBrowserSessionSubscription.ts
    sha: 144897187f1eb8cc478a0e4475745b72ef5e961e
    lines: 1-48
  - path: packages/core/src/contracts/BrowserCommandSchema.ts
    sha: 85e55e01e88498f3f157545ec84247452444f456
    lines: 1-13
  - path: packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts
    sha: 405e6cd86d36f50924be18df44e0175efd9831a2
    lines: 25-71
  - path: packages/system-worker/src/aggregateSessionChain/onConnect/onConnect.ts
    sha: c51160d690ae99075fd3044342ee934ed8bf558a
    lines: 43-68
  - path: packages/browser/src/AggregateNode/AggregateSharedWorkerApi.ts
    sha: 566ebd38dba11d7c0cc52cdfb120b51c514951e1
    lines: 1-76
  - path: packages/browser/src/AggregateNode/AggregateBrowserSessionApi.ts
    sha: efe052599c3fd248e46c7bdf0a6087edb1fd9b1d
    lines: 199-212
  - path: packages/browser/src/Node/BrowserSessionPushPausedSchema.ts
    sha: 0b477cd9db4cf2d416387ff41042088ad8752935
    lines: 1-5
  - path: packages/browser/src/sessionReplica/openServiceSessionReplica.ts
    sha: 149409b26016c361c2e42eb6a36cf5b30f50d97c
    lines: 1-212
  - path: packages/browser/src/sessionReplica/openServiceReplica.ts
    sha: 5aebec485b6d92f18b8050c83a22531399483ead
    lines: 1-60
  - path: packages/browser/src/sessionReplica/makeServiceReplicaReceiver.ts
    sha: 55e0f0acb53a372c6c0992bc75669b9271b559df
    lines: 1-313
  - path: packages/system-worker/src/ServiceSessionApi/createWebSocketTicket/createWebSocketTicket.ts
    sha: 24c73389875922686cb91dbad90292dc6ede53e3
    lines: 67-92
  - path: packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts
    sha: 4fee50b7aa46276217d460cecd846fa23dfa7caa
    lines: 19-27
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts
    sha: e7dcc74f29f3ae65c41d92a68671cdc5f172296b
    lines: 1-57
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/validateSessionAdmission.ts
    sha: 4f9de69d6b9138dc9a96d1f2359883501d7626c7
    lines: 19-83
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/createSessionWebSocketTicket.ts
    sha: f01b78403fe33105392706c796ef4b6eb233ebf3
    lines: 20-74
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts
    sha: 8200df5e15d370246ac3edf5522dea32ce2f44b1
    lines: 30-59
  - path: packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts
    sha: 5f6b3e39680936fab581f962d9d84fc409ca80a3
    lines: 25-113
  - path: packages/system-worker/src/ServiceActorVersionChain/onMessage/onMessage.ts
    sha: 447d561a8c0bb56cb92dd53c4e9b2cae3dd4862d
    lines: 25-56
  - path: packages/system-worker/src/ServiceActorVersionChain/onMessage/replayServiceSocketCommands.ts
    sha: 4bef3fbc0092c915143eec193e190afd7bb80c09
    lines: 100-200
  - path: packages/core/src/aggregateSession/installAggregateNodeView.ts
    sha: a372e022645811cbeb9a17c29555ea0b97a52dd8
    lines: 61-247
  - path: packages/core/src/serviceSession/installServiceNodeView.ts
    sha: f794eb6511567508aaba8ae3fba66139a76c16d6
    lines: 170-240
  - path: packages/core/src/Node/NodeCommandCoverage.ts
    sha: 6973521e50b725a256bdb1081b382e68ad8d87d9
    lines: 6-29
  - path: packages/browser/src/makeSharedWorker.ts
    sha: fcf989b57ea27beebad2e6608e24a799db03a346
    lines: 1-57
  - path: packages/core/src/AggregateNode/retainAggregateFinalTx.ts
    sha: 18f05ecd98b5daaf320d518498411a6aeec9433e
    lines: 55-140
  - path: packages/core/src/Node/makeNodeSubscriptions.ts
    sha: ba8e22cdc47ebdf9fe52e0c5e7e05cc6a50da707
    lines: 34-78
  - path: packages/system-worker/src/aggregateSessionChain/connectionState.ts
    sha: 1d504c5fc6189d7e3e82c181de61cc8ac59fe097
    lines: 5-54
  - path: packages/browser/src/AggregateNode/resolveAggregateNode.ts
    sha: 4448bb6c979d6976cbe77d993a1263ba8fc5abbc
    lines: 61-88
  - path: packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts
    sha: 417ac4516f7fa186d6fac21d0b59a17424f2bd55
    lines: 49-302
  - path: packages/core/src/Node/nodeViewRowChanges.ts
    sha: 330781b0d441927b7e721d406e8e55f2d7572329
    lines: 1-62
  - path: packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts
    sha: c0fbe97d9e0a7bf082b8269f2af23451d8bcae11
    lines: 1-254
---

# Browser session startup and synchronization

AggregateNode and ServiceNode retain authoritative resources, immutable original/final history, independent producer admission progress and one derived optimistic graph. Each attached replica retains only its own local submissions and their known Node allocation. Initial attachment and reconnect both install coherent Node views; backend socket replay still carries selected exposed commands to the Node.

## Trigger

1. Register the same pure session definition used by the tab and an independent worker projection layer.
   - [`makeSharedWorker.ts`](../../../packages/browser/src/makeSharedWorker.ts) — registers one session definition and selects its runtime from the worker name.
2. Connect to the request-routed SharedWorker, validate the executable, and independently authenticate the attachment there. Its verified full identity selects the Node; subscribe with that session's pending Node commands.
   - [`makeConnectedAggregateConnection.ts`](../../../packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts) — fences the worker and attachment before subscription.
   - [`makeConnectedServiceConnection.ts`](../../../packages/browser/src/ServiceNode/makeConnectedServiceConnection.ts) — binds the Service identity and pending Node commands directly, preserving their known allocation.

```mermaid
sequenceDiagram
    participant Synchronization as AggregateNodeSynchronization
    participant AggregateNode
    participant ReplicaReceiver as makeAggregateReplicaReceiver
    Synchronization->>AggregateNode: node.receiveCommand(...)
    AggregateNode->>AggregateNode: retainAggregateFinalTx(...)
    AggregateNode->>AggregateNode: optimisticView.project(...)
    AggregateNode->>ReplicaReceiver: sink.view(...)
    ReplicaReceiver->>ReplicaReceiver: installAggregateNodeView(...)
```

## Annotated workflow steps

1. Deliver a selected exposed command through the current socket attempt.
   - [`AggregateNodeSynchronization.ts:411-420`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L411-L420) — waits for node.receiveCommand under the current attempt fence.
2. Commit final evidence, authoritative resources and public checkpoint together.
   - [`AggregateNode.ts:710-726`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L710-L726) — runs final retention in the Node gate's transaction and requests publication after commitment.
   - [`retainAggregateFinalTx.ts:55-140`](../../../packages/core/src/AggregateNode/retainAggregateFinalTx.ts#L55-L140) — checks exact final equality and commits final history, selected resources and checkpoint/admission progress.
3. Reconstruct shared pending optimism after the durable commit.
   - [`AggregateNode.ts:487-515`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L487-L515) — caches the derived graph by nodeId, Node prefix and authoritative checkpoint; a reconstruction failure withholds that capture.
4. Publish the graph with captured prefix, exact owned-input coverage and compact final resolutions outside SQL.
   - [`makeNodeSubscriptions.ts:34-78`](../../../packages/core/src/Node/makeNodeSubscriptions.ts#L34-L78) — coalesces captures, fences retired/reset leases and awaits sink acknowledgement after capture returns.
5. Install resources, resolve existing local rows and replay only uncovered own originals in one synchronous transaction.
   - [`installAggregateNodeView.ts:61-166`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts#L61-L166) — validates identity, captured prefix, local coverage and final resolution before resource replacement.
   - [`installAggregateNodeView.ts:196-247`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts#L196-L247) — captures the preceding view, installs resources and compares after Aggregate replay.
   - [`installServiceNodeView.ts:191-240`](../../../packages/core/src/serviceSession/installServiceNodeView.ts#L191-L240) — performs the same comparison after updating serviceIndex and replaying Service commands.

Each full install compares the visible resources before replacement with
the final view after replay. `replaceNodeViewRowChangesTx` uses
`makeSelectedResourceDelta` to replace intermediate deletes, inserts and
replay writes with that final difference. It supplies previous values for
updates and deletions and an empty change set for unchanged models.
[Predicate dependencies](../QueriesAndTransactions.md#predicate-dependencies)
therefore ignore an unchanged optimistic confirmation.

- [`replaceNodeViewRowChangesTx`](../../../packages/core/src/Node/nodeViewRowChanges.ts) — reconstructs both sides of each visible change and suppresses table fallback for unchanged models.

Admission advances `admittedThroughPushIndex` independently.
`aggregateIndex` or `serviceIndex` and `dispositionChainHash` identify the
authoritative resources. `outcomeIndex` proves contiguous private final
exposure. `nodeIndex` labels the installed optimistic prefix. Node retention
returns `sessionId`, `sessionIndex`, `nodeId`, `nodeIndex` and `pushIndex`.

The Actor socket submits ID-less input to AggregateChain or ServiceChain.
[Protected Actor pushes](../server/admitAggregateCommands.md#annotated-workflow-steps)
require current access even on retry. First admission and authorized retry
at the latest admitted position return the Chain-assigned ID. An earlier
covered position receives a progress acknowledgement. The originating Node can also learn the ID from its selected final and use that final to resolve optimism. Exact input recovery rejects conflicting input or missing known retention. Existing current-attempt, identity, private failure and replacement fences remain. [Plan 234](../../archive/plans/234-plan-node-owned-optimistic-views-and-session-replicas.md) records the current runtime verification independently of this workflow description.

- [`NodeCommandCoverage.ts:6-29`](../../../packages/core/src/Node/NodeCommandCoverage.ts#L6-L29) — defines local submission correlation and the all-null/all-known Node allocation.

## Actor readiness and reconnect

Each online attachment obtains an authenticated ticket with its full claims. The SharedWorker selects the identity's Node and joins its live connection when available. A Node opening a connection presents its ticket, receives `initializing`, and waits for `ready`. The actor Chain registers the connection before it checks the actor Repo's durable readiness. [Aggregate resolution](../../../packages/browser/src/AggregateNode/resolveAggregateNode.ts) · [Service resolution](../../../packages/browser/src/ServiceNode/resolveServiceNode.ts) · [Actor socket](../../../packages/browser/src/Node/openActorSocket.ts)

A fresh Node then fetches and installs its selected snapshot. The synchronization driver sends `resume` on that socket with the installed public and private checkpoints. A returning Node resumes its own durable checkpoints, producer ID, and pending commands. If a retained Node needs to recover missing resources or completion evidence, the runtime fetches a producer-specific snapshot. [Aggregate runtime](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts) · [Service runtime](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts)

For a [protected Aggregate Actor](../server/SelectedViews.md#protected-aggregate-access),
`makeAggregateWorkerRuntime` reserves a fresh `nodeId` and requests
`getSnapshot({ nodeId, expectedGrantId })`. That checked snapshot binds the
producer. `AggregateNodeSynchronization.verifyRegistration` uses
`create: false`. Socket resume also requires the existing binding. Neither
step can turn an old Node into a producer for a replacement grant.

An unavailable check on a live socket leaves the Node offline for retry.
When the browser observes revocation or a different grant,
`aggregateSessionDiscovery.observeGrant` retires the old grant's sessions
and cached resources across definitions and releases. It invalidates resume
references before removing Node storage and clearing journals. A fresh
authorized open uses a new Node and snapshot. Unrelated sessions and
application drafts keep their own storage.

- [`makeAggregateWorkerRuntime.ts:254-276`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L254-L276) — reserves the producer ID before requesting and checking a protected snapshot.
- [`AggregateNodeSynchronization.ts:351-363`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L351-L363) — requests verification of the existing Node under its grant.
- [`AggregateNodeSynchronization.ts:535-567`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L535-L567) — retries unavailable access and reports definitive revocation.
- [`makeAggregateSharedWorker.ts:287-302`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L287-L302) — retires a denied attachment even before offline discovery becomes available.
- [`aggregateSessionDiscovery.observeGrant`](../../../packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts) — retires affected entries transactionally and leaves interrupted storage cleanup eligible for retry.

Sign-out advances the origin's login revision and clears all resume references. Each connected host retires attachments bound to an earlier revision. Published APIs attempt signed-out delivery before detachment with bounded subscriber acknowledgement. The page latches sign-out and does not start new discovery on focus/pageshow; its namespace watcher uses authenticated storage identity rather than the host routing name.

- [`makeAggregateSharedWorker.ts:49-78`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L49-L78) — reserves the closing gate before revocation and retains namespace exclusion through ordered cleanup.
- [`makeAggregateWorkerRuntime.ts:995-1011`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L995-L1011) — invalidates offline eligibility, clears authentication and awaits bounded API notifications before detaching.
- [`AggregateBrowserSessionApi.ts:199-212`](../../../packages/browser/src/AggregateNode/AggregateBrowserSessionApi.ts#L199-L212) — caps one signed-out acknowledgement wait at one second.
- [`makeConnectedAggregateConnection.ts:397-409`](../../../packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts#L397-L409) — watches the authenticated database namespace selected from the delivered identity.

## Ticket issue, spend and strict resume

The returned ticket is a random secret; SystemRepo retains four required columns:
`ticketHash`, `sessionFamily`, typed `admission` and a thirty-second `expiresAt`.
Aggregate Actor and Service Actor admissions retain exact release coordinates, a session lock, verified claims and the issued Node identity. Actor `nodeId` may be null at ticket issuance. Protected Aggregate tickets bind `grantId` and the forwarded `x-zerospin-grant` carries that value to AggregateActorVersionChain. Command submission requires the complete producer tuple. [Admission schemas](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts)

`createSessionWebSocketTicket` accepts an `ISessionAdmission` tuple, strictly
decodes it and validates the full authored lock, claims and verified userId
before generating the secret or its hash. Expiry cleanup and insertion share
one synchronous transaction. Ticket issuance validates already bound authority;
credential authentication belongs to the upstream Actor admission capability.

- [`createWebSocketTicket.ts:26-64`](../../../packages/system-worker/src/AggregateSessionApi/createWebSocketTicket/createWebSocketTicket.ts#L26-L64) — checks the current grant before binding the ticket.
- [`forwardSessionSocket.ts:64-73`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L64-L73) — forwards the protected grant from the spent admission.
- [`validateSessionAdmission.ts:53-83`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/validateSessionAdmission.ts#L53-L83) — checks the Actor release binding and asks the owning Aggregate or Service release to validate the Actor session.
- [`createSessionWebSocketTicket.ts:20-74`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/createSessionWebSocketTicket.ts#L20-L74) — accepts typed admission, strictly decodes it before random generation and retains only the secret hash after atomic expiry cleanup/insertion.

Route-family matching spends exactly one row before retained-admission decoding
or expiry checks; wrong-family requests cannot spend it. Expiry, corrupt admission,
forwarding failure and failed upgrade leave it consumed. Forwarding derives the
selected owner and trusted headers directly from admission and replaces all client
`x-zerospin-*` headers. AggregateActorVersionChain or ServiceActorVersionChain installs the socket after the ticket is spent.

- [`consumeSessionWebSocketTicket.ts:30-59`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts#L30-L59) — filters DELETE RETURNING by hash/family, then decodes the spent row and checks its family and deadline.
- [`forwardSessionSocket.ts:25-33`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L25-L33) — removes the complete query and every incoming trusted-prefix header.

ServiceActorVersionChain stores exact admitted contract/model name selections in
its three-column `connectionLocks` row and compact `initializing`, `awaiting-resume`, `replaying`
or `live` attachment state. It resolves those capabilities through its exact bound
Service release. Attachment claims retain their encoded representation after
authored-codec validation, so ordinary command authority and historical private
ownership compare the same provenance. Every message validates the attachment and
capabilities, then decodes one strict tagged protocol union. Resume binds its
producer and exact public/hash/private checkpoint. Bounded captured replay yields
between pages and reads immutable history from local rows or Archives. After
Archive awaits, replay revalidates the retained capability row and attachment
before changing phase or sending commands. The final logical-head recheck,
completion and live marker execute in one synchronous turn. Live publication is isolated per connection after
ServiceActorVersionChain commits the projected history received from
ServiceActorVersionRepo.

```mermaid
sequenceDiagram
  autonumber
  participant synchronization as synchronization: ServiceNodeSynchronization
  participant sessionApi as sessionApi: ServiceSessionApi
  participant systemRepo as systemRepo: SystemRepo
  participant chain as chain: ServiceActorVersionChain
  participant node as node: ServiceNode
  synchronization->>sessionApi: sessionApi.createWebSocketTicket(...)
  sessionApi->>systemRepo: systemRepo.createSessionWebSocketTicket(...)
  systemRepo-->>sessionApi: single-use secret
  sessionApi-->>synchronization: ticket
  synchronization->>systemRepo: new WebSocket(...)
  systemRepo->>systemRepo: consumeSessionWebSocketTicket(...)
  systemRepo->>chain: owner.fetch(...)
  chain-->>synchronization: initializing, then ready
  opt no durable Node checkpoint
    synchronization->>sessionApi: getSnapshot(...)
    synchronization->>node: install selected snapshot
  end
  synchronization->>chain: resume from installed checkpoint
  chain->>chain: replayServiceSocketCommands(...)
  chain-->>synchronization: tagged bounded commands
  chain-->>synchronization: replay-complete(public index, hash, outcome index)
  synchronization->>node: node.snapshot()
  node-->>synchronization: matching committed checkpoint
```

## Annotated workflow steps

1. Request a ticket through the freshly authorized session capability.
   - [Service attachment](../../../packages/browser/src/ServiceNode/resolveServiceNode.ts) verifies the incoming attachment with its own credentials and obtains its ticket.

2. Issue the ticket for the authorized Service release, projection userId, claims and session lock. This permits the socket to open the actor Chain on its first use. [Service ticket issuance](../../../packages/system-worker/src/ServiceSessionApi/createWebSocketTicket/createWebSocketTicket.ts)

3. Retain only a random-secret hash with canonical admission and expiry.
   - [`createSessionWebSocketTicket.ts:44-74`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/createSessionWebSocketTicket.ts#L44-L74) — validates admission before random bytes/hash generation and returns the secret only after ticket retention.

4. Return the ticket through the authorized capability.
   - [Service ticket issuance](../../../packages/system-worker/src/ServiceSessionApi/createWebSocketTicket/createWebSocketTicket.ts) returns the ticket and verified identity to the caller.

5. Open only the matching ticket route.
   - [Actor socket](../../../packages/browser/src/Node/openActorSocket.ts) opens the family-specific WebSocket route with the ticket as its only query parameter.
   - [`handleFetch.ts:25-51`](../../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts#L25-L51) — rejects invalid method/path, upgrade or ticket query before consumption.

6. Spend the matching-family ticket before decoding or forwarding.
   - [`handleFetch.ts:52-71`](../../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts#L52-L71) — selects the Service family and maps consumption refusal before forwarding.
   - [`consumeSessionWebSocketTicket.ts:30-59`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts#L30-L59) — deletes one matching row before validating its retained admission, family and expiry.

7. Forward trusted admission to its exact selected owner.
   - [`forwardSessionSocket.ts:25-33`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L25-L33) — strips the credential query and caller trusted-prefix headers.
   - [`forwardSessionSocket.ts:66-99`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L66-L99) — derives the Service Actor Chain key and full trusted headers from the spent admission.
   - [`forwardSessionSocket.ts:149-164`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L149-L164) — calls owner.fetch outside SQL and returns a failure response if forwarding fails.

8. Wait for actor readiness, install the selected snapshot when the Node has no durable checkpoint, and send the tagged public and private resume checkpoints on the same socket.
   - [Service synchronization](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts) sends the Node identity, outcomeIndex, serviceIndex and dispositionChainHash after readiness.

9. Enter replay only from the awaiting-resume phase.
   - [`onMessage.ts:25-56`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/onMessage.ts#L25-L56) — revalidates attachment/capabilities and dispatches strict resume only from awaiting-resume.

10. Deliver bounded historical private and public segments from local rows or Archives; revalidate retained authority after awaits.
    - [`replayServiceSocketCommands.ts:100-174`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/replayServiceSocketCommands.ts#L100-L174) — replays complete bounded public/private history and checks retained authority after Archive awaits.

11. Join replay to live after public/private coverage, with no await between the final logical-head/authority check, completion and live marker.
    - [`replayServiceSocketCommands.ts:175-200`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/replayServiceSocketCommands.ts#L175-L200) — rechecks current authority and the logical head before replay-complete and live installation in one synchronous turn.

12. Read Node metadata after ordered command retention.
    - [`ServiceNodeSynchronization.ts:399-420`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L399-L420) — serializes message handling and awaits each command retention.
    - [`ServiceNodeSynchronization.ts:534-535`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L534-L535) — snapshots the Node when replay-complete reaches that queue.

13. Accept completion only when all committed cursors match.
    - [`ServiceNodeSynchronization.ts:534-547`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L534-L547) — requires matching public index/hash/private prefix before synchronization becomes online.

Commands are accepted only in live phase. A synchronous claim permits one ordinary admission at a time; complete command authority binds actor version, full claims, session, Node and admitted contract. The admitted command must exactly equal immutable submitted input before admission acknowledgement. Closing invalidates late replies and deletes the connection lock. Admission acknowledgement and transport reconnect do not establish an execution `outcome`.

The Aggregate Actor protocol uses its bound Actor projection key and full admitted connection claims, with an Aggregate cursor, independent private prefix and hash-completion proof. Actor socket forwarding carries the selected lock and `x-zerospin-claims`; the receiving Chain validates lock Actor name/version against its bound key.

- [`onConnect.ts:43-68`](../../../packages/system-worker/src/aggregateSessionChain/onConnect/onConnect.ts#L43-L68) — checks the selected lock against the bound Actor key and decodes the trusted claims header.
- [`admitAggregateSessionCommand.ts:34-51`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts#L34-L51) — binds the submitted command to the Actor key, full connection claims, session and Node before admission.

Actor connection state stores full admitted `claims` under its bound Actor projection key. Private Node replay validates caller Actor name/version against that key before comparing full claims, session name and Node ID.

Actor history activation remains available when its authored release is removed,
but retained socket capabilities do not outlive current authored authority.
Aggregate capability reads resolve the exact release, Actor/path, full claims and
selected ordinary contracts/models before disclosure, including after hibernation
or an Archive await. Service retains its corresponding current-release checks.
SystemRepo's existing admission validation remains responsible for newly forwarded
connections.

- [`readAggregateConnectionCapabilities.ts:26-131`](../../../packages/system-worker/src/aggregateSessionChain/readAggregateConnectionCapabilities.ts#L26-L131) — selects the attachment schema and checks current Actor declaration/identity authority before using retained selections.

Arrays, untagged fallback messages, old cursor fields and external responses on ordinary push are rejected.

## Lifetime and failure boundaries

One attempt owns listeners, handshake timeout, socket, cancellation and ordered delivery work. Stop first invalidates admission/reconnect work, cancels owned waits and drains tracked callbacks. Final capability publication rechecks lifetime identity; stale work cannot restore readiness. The replica receiver commits coherent view/local resolution changes before publication and preserves telemetry in its store updater. Subscription failure withdraws readiness; offline availability can retain local staging when the Node is still usable.

Fixed schemas require empty storage for the corresponding server owners, browser Nodes and tab journals. This cutover does not preserve deprecated rows or wire fields. See [claims and admission](./Identity.md), [bootstrap](./bootstrapBrowserSession.md).
