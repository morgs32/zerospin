---
title: Browser Session Startup and SharedWorker Synchronization
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/aggregateSessionChain/readAggregateConnectionCapabilities.ts
    sha: 28c1f6f94f0e17fb79a0ec3e10f925d90dbde715
    lines: 23-114
  - path: packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts
    sha: b270a12eb6517b5c93e160d28f863475dc385a5e
    lines: 432-646
  - path: packages/browser/src/AggregateNode/attach/attach.ts
    sha: fd99395fc0a47de54916476c4475379854919a41
    lines: 1-138
  - path: packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts
    sha: 6532357f8a0f1ba4936aa4083c5c1b5d615aa8dc
    lines: 254-1535
  - path: packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts
    sha: 925d7dbde152ae463494e1445d3ab05b8963a597
    lines: 190-1022
  - path: packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts
    sha: 84528f2780cf7c98c0007ab3acc1a9be82326212
    lines: 351-638
  - path: packages/browser/src/createAggregateSessionWebSocketTicket.ts
    sha: 31b7633064fbb40a0ab608a86b7f1b40018c14ce
    lines: 1-106
  - path: packages/system-worker/src/AggregateSessionApi/createWebSocketTicket/createWebSocketTicket.ts
    sha: 476281c38b7637a6b9c97e743939113815ab6e4e
    lines: 26-64
  - path: packages/core/src/aggregateSession/AggregateSocketProtocolSchema.ts
    sha: 5153860f3062cfdd82db81dafb3b2328a50988b0
    lines: 1-87
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/onMessage.ts
    sha: a2929233cde60b057a4d4a83c3ed6f9bfe23dc5b
    lines: 1-132
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts
    sha: 542b06cd9ccf59691892b5417e7e70085383a3f6
    lines: 133-217
  - path: packages/system-worker/src/aggregateSessionChain/getBrowserCommands/getBrowserCommands.ts
    sha: a022408ef39be0b19a47f253792a660d2ede878a
    lines: 93-175
  - path: packages/core/src/AggregateNode/AggregateNode.ts
    sha: e53cad69283df682987ea9c0d462383fe93f2930
    lines: 676-955
  - path: packages/system-worker/src/aggregateSessionChain/AggregateSessionChain.ts
    sha: 11cb0d2c8772185bae083dd5cdd784890ca6b479
    lines: 205-234
  - path: packages/browser/src/ServiceNode/makeConnectedServiceConnection.ts
    sha: 6e5ffbc23c5e6757a4c6a2d3577473e11c99383c
    lines: 333-543
  - path: packages/browser/src/AggregateNode/subscribe/subscribe.ts
    sha: 755ce16e29a60f02f4fc949c970e7343ae2193f6
    lines: 1-120
  - path: packages/browser/src/sessionReplica/openAggregateSessionReplica.ts
    sha: e2a2c1651a48d737fba3348c1601784ea7d54883
    lines: 1-266
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSocketCommand.ts
    sha: ce7498f407bd07a7011289bd73b1a5b16a1d01ae
    lines: 61-82
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts
    sha: 8c51ce7faaffe35e3ee199e84c1eedc9e2faeaa8
    lines: 28-58
  - path: packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts
    sha: 0d93e0c8b2f8cb9e2e687457b5ec2f13d19e7c13
    lines: 333-667
  - path: packages/browser/src/Node/makeBrowserSessionSubscription.ts
    sha: 4ed5ac7de9fd8e1ab6ea45817e122330b5cf0fa2
    lines: 1-63
  - path: packages/core/src/contracts/BrowserCommandSchema.ts
    sha: 971c4034bd636d54c98a2f092a9c4aef1cb15db1
    lines: 1-19
  - path: packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts
    sha: a0f93172345b072c48415af845ce6e31a8b44b12
    lines: 29-98
  - path: packages/system-worker/src/aggregateSessionChain/onConnect/onConnect.ts
    sha: 5c147ff05d2e9b1469f7fa59fcbcf531529fa8c2
    lines: 43-77
  - path: packages/browser/src/AggregateNode/AggregateSharedWorkerApi.ts
    sha: 2fc7c36c777a53caa7e5fe273ae5aa22a4700841
    lines: 1-102
  - path: packages/browser/src/AggregateNode/AggregateBrowserSessionApi.ts
    sha: 020f212d69970f752487b7daecff4fbe148e9730
    lines: 208-233
  - path: packages/browser/src/Node/BrowserSessionPushPausedSchema.ts
    sha: 60ad591d619ef5510011a9aa84ba4a46497957bf
    lines: 1-5
  - path: packages/browser/src/sessionReplica/openServiceSessionReplica.ts
    sha: c48757a21061485d61e73ae77a553f1e23092275
    lines: 1-247
  - path: packages/browser/src/sessionReplica/openServiceReplica.ts
    sha: eaf51d1012d35147c3d8d5be8aab553d9030a748
    lines: 1-60
  - path: packages/browser/src/sessionReplica/makeServiceReplicaReceiver.ts
    sha: 0a9572c146973c890375083e7752f73cc7421138
    lines: 1-380
  - path: packages/system-worker/src/ServiceSessionApi/createWebSocketTicket/createWebSocketTicket.ts
    sha: 24c73389875922686cb91dbad90292dc6ede53e3
    lines: 61-85
  - path: packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts
    sha: 1d0732af32624cf44bf5fe674a135b07ff4cff9d
    lines: 97-104
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts
    sha: e7dcc74f29f3ae65c41d92a68671cdc5f172296b
    lines: 1-57
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/validateSessionAdmission.ts
    sha: 02060a40e0387d312562acef0bee47fc32df9869
    lines: 17-49
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/createSessionWebSocketTicket.ts
    sha: 4f746424e72ee66431d00bac460d69b0d80d7b6a
    lines: 20-74
  - path: packages/system-worker/src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts
    sha: 41c37e3debcac202575bfe49af4f5878e0cf0843
    lines: 30-59
  - path: packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts
    sha: 5f6b3e39680936fab581f962d9d84fc409ca80a3
    lines: 25-113
  - path: packages/system-worker/src/ServiceActorVersionChain/onMessage/onMessage.ts
    sha: 447d561a8c0bb56cb92dd53c4e9b2cae3dd4862d
    lines: 25-60
  - path: packages/system-worker/src/ServiceActorVersionChain/onMessage/replayServiceSocketCommands.ts
    sha: 51a3781368e48c89e739e73379c697981a2cd99e
    lines: 140-225
  - path: packages/core/src/aggregateSession/installAggregateNodeView.ts
    sha: a372e022645811cbeb9a17c29555ea0b97a52dd8
    lines: 66-247
  - path: packages/core/src/serviceSession/installServiceNodeView.ts
    sha: f794eb6511567508aaba8ae3fba66139a76c16d6
    lines: 191-240
  - path: packages/core/src/Node/NodeCommandCoverage.ts
    sha: 8a642daff863c316e2dcbbe83c6fe40fa42a60a7
    lines: 6-29
  - path: packages/browser/src/makeSharedWorker.ts
    sha: 6ad3d42b9e64ddc0a262fa7e298efddf1b66108f
    lines: 58-102
  - path: packages/core/src/AggregateNode/retainAggregateFinalTx.ts
    sha: 92cc421ba449dacaafd6b8808a91296fafb66b50
    lines: 55-140
  - path: packages/core/src/Node/makeNodeSubscriptions.ts
    sha: ba8e22cdc47ebdf9fe52e0c5e7e05cc6a50da707
    lines: 34-78
  - path: packages/system-worker/src/aggregateSessionChain/connectionState.ts
    sha: c04b7670d384248ee97c32b120d1822fd4d3ba6a
    lines: 1-40
  - path: packages/browser/src/AggregateNode/resolveAggregateNode.ts
    sha: f985b9044683513e4206047269029fc6af752589
    lines: 92-123
  - path: packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts
    sha: 417ac4516f7fa186d6fac21d0b59a17424f2bd55
    lines: 57-302
  - path: packages/core/src/Node/nodeViewRowChanges.ts
    sha: 2951a66a55bf18cd67bccf4ec843e307c9b3f0bd
    lines: 27-65
  - path: packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts
    sha: c0fbe97d9e0a7bf082b8269f2af23451d8bcae11
    lines: 152-214
  - path: packages/browser/src/ServiceNode/resolveServiceNode.ts
    sha: 16bc8fe9cecbb13ecd6b0a5e98edc7dbbef550eb
    lines: 61-82
  - path: packages/browser/src/Node/openActorSocket.ts
    sha: bc0b2e494aeb624d896bc38e7f91b17fe3936d5e
    lines: 30-77
  - path: packages/browser/src/Node/waitForDevelopmentSystem.ts
    sha: 6e197c6dc96a865390c06b4e7339434545d07d7d
    lines: 59-79
---

# Browser session startup and synchronization

AggregateNode and ServiceNode retain authoritative resources, immutable original/final history, independent producer admission progress and one derived optimistic graph. Each attached replica retains only its own local submissions and their known Node allocation. Initial attachment and reconnect both install coherent Node views; backend socket replay still carries selected exposed commands to the Node.

## Trigger

1. Register the same pure session definition used by the tab and an independent worker projection layer.
   - [`makeSharedWorker.ts:58-102`](../../../packages/browser/src/makeSharedWorker.ts#L58-L102) — registers one session definition and selects its runtime from the worker name.
2. Connect to the request-routed SharedWorker, validate the executable, and independently authenticate the attachment there. Its verified full identity selects the Node; subscribe with that session's pending Node commands.
   - [`makeConnectedAggregateConnection.ts:432-444`](../../../packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts#L432-L444) — attaches the Aggregate request with the admission and recovery callbacks.
   - [`makeConnectedAggregateConnection.ts:634-646`](../../../packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts#L634-L646) — subscribes with the replica’s session ID and pending commands and waits for readiness.
   - [`makeConnectedServiceConnection.ts:333-352`](../../../packages/browser/src/ServiceNode/makeConnectedServiceConnection.ts#L333-L352) — passes the selected user, login revision and previously verified Service claims when available.
   - [`makeConnectedServiceConnection.ts:531-543`](../../../packages/browser/src/ServiceNode/makeConnectedServiceConnection.ts#L531-L543) — submits the Service replica’s pending commands on subscription.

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
   - [`AggregateNodeSynchronization.ts:633-638`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L633-L638) — waits for node.receiveCommand under the current attempt fence.
2. Commit final evidence, authoritative resources and public checkpoint together.
   - [`AggregateNode.ts:938-955`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L938-L955) — runs final retention in the Node gate's transaction and requests publication after commitment.
   - [`retainAggregateFinalTx.ts:55-140`](../../../packages/core/src/AggregateNode/retainAggregateFinalTx.ts#L55-L140) — checks exact final equality and commits final history, selected resources and checkpoint/admission progress.
3. Reconstruct shared pending optimism after the durable commit.
   - [`AggregateNode.ts:676-750`](../../../packages/core/src/AggregateNode/AggregateNode.ts#L676-L750) — caches the graph by Node ID, Node prefix and authoritative checkpoint. Failed reconstruction clears the cached view.
4. Publish the graph with captured prefix, exact owned-input coverage and compact final resolutions outside SQL.
   - [`makeNodeSubscriptions.ts:34-78`](../../../packages/core/src/Node/makeNodeSubscriptions.ts#L34-L78) — coalesces captures, fences retired/reset leases and awaits sink acknowledgement after capture returns.
5. Install resources, resolve existing local rows and replay only uncovered own originals in one synchronous transaction.
   - [`installAggregateNodeView.ts:66-195`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts#L66-L195) — validates identity, captured prefix, local coverage and final resolution before resource replacement.
   - [`installAggregateNodeView.ts:196-247`](../../../packages/core/src/aggregateSession/installAggregateNodeView.ts#L196-L247) — captures the preceding view, installs resources and compares after Aggregate replay.
   - [`installServiceNodeView.ts:191-240`](../../../packages/core/src/serviceSession/installServiceNodeView.ts#L191-L240) — performs the same comparison after updating serviceIndex and replaying Service commands.

Each full install compares the visible resources before replacement with
the final view after replay. `replaceNodeViewRowChangesTx` uses
`makeSelectedResourceDelta` to replace intermediate deletes, inserts and
replay writes with that final difference. It supplies previous values for
updates and deletions and an empty change set for unchanged models.
[Predicate dependencies](../QueriesAndTransactions.md#predicate-dependencies)
therefore ignore an unchanged optimistic confirmation.

- [`nodeViewRowChanges.ts:27-65`](../../../packages/core/src/Node/nodeViewRowChanges.ts#L27-L65) — reconstructs both sides of each visible change and suppresses table fallback for unchanged models.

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

Each online attachment obtains an authenticated ticket with its full claims. The SharedWorker selects the identity's Node and joins its live connection when available. A Node opening a connection presents its ticket, receives `initializing`, and waits for `ready`. The actor Chain registers the connection before it checks the actor Repo's durable readiness.

- [`resolveAggregateNode.ts:92-123`](../../../packages/browser/src/AggregateNode/resolveAggregateNode.ts#L92-L123) — verifies the Aggregate selection and records its protected grant.
- [`resolveServiceNode.ts:61-82`](../../../packages/browser/src/ServiceNode/resolveServiceNode.ts#L61-L82) — checks the Service user and bound claims before returning the ticket.
- [`openActorSocket.ts:57-77`](../../../packages/browser/src/Node/openActorSocket.ts#L57-L77) — waits for the Actor’s readiness signal before handing off the socket.

A fresh Node then fetches and installs its selected snapshot. The synchronization driver sends `resume` on that socket with the installed public and private checkpoints. A returning Node resumes its own durable checkpoints, producer ID, and pending commands. If a retained Node needs to recover missing resources or completion evidence, the runtime fetches a producer-specific snapshot.

For a [protected Aggregate Actor](../server/SelectedViews.md#protected-aggregate-access),
`makeAggregateWorkerRuntime` reserves a fresh `nodeId` and requests
`getSnapshot({ nodeId, expectedGrantId })`. That checked snapshot binds the
producer. `AggregateNodeSynchronization.verifyRegistration` uses
`create: false`. Socket resume also requires the existing binding. Neither
step can turn an old Node into a producer for a replacement grant.

An unavailable check on a live socket leaves the Node offline for retry.
During recovery, `session-access-unavailable` keeps an already attached
Node waiting for fresh proof. Confirmed revocation retires its offline
reference.
When the browser observes revocation or a different grant,
`aggregateSessionDiscovery.observeGrant` retires the old grant's sessions
and cached resources across definitions and releases. It invalidates resume
references before removing Node storage and clearing journals. A fresh
authorized open uses a new Node and snapshot. Unrelated sessions and
application drafts keep their own storage.

- [`makeAggregateWorkerRuntime.ts:254-276`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L254-L276) — reserves the producer ID before requesting and checking a protected snapshot.
- [`AggregateNodeSynchronization.ts:351-363`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L351-L363) — requests verification of the existing Node under its grant.
- [`AggregateNodeSynchronization.ts:535-560`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L535-L560) — retries unavailable access and reports definitive revocation.
- [`makeAggregateWorkerRuntime.ts:861-877`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L861-L877) — enables access retries for published attachments and retires the grant on `session-access-revoked`.
- [`waitForDevelopmentSystem.ts:59-79`](../../../packages/browser/src/Node/waitForDevelopmentSystem.ts#L59-L79) — retries an unavailable check after three seconds and waits while the browser is offline. Retiring the owner cancels the wait.
- [`makeAggregateWorkerRuntime.ts:643-658`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L643-L658) — passes the revoked grant ID to discovery without waiting for cleanup to acquire the current owner’s storage lease.
- [`makeAggregateSharedWorker.ts:287-302`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L287-L302) — retires a denied attachment even before offline discovery becomes available.
- [`aggregateSessionDiscovery.ts:152-195`](../../../packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts#L152-L195) — marks affected keys retired and removes matching resume references in one transaction.
- [`aggregateSessionDiscovery.ts:196-214`](../../../packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts#L196-L214) — broadcasts the keys, clears their journals and removes storage. Interrupted deletions remain pending for the next observation.

Sign-out advances the origin's login revision and clears all resume references. Each connected host retires attachments bound to an earlier revision. Published APIs attempt signed-out delivery before detachment with bounded subscriber acknowledgement. The page latches sign-out and does not start new discovery on focus/pageshow; its namespace watcher uses authenticated storage identity rather than the host routing name.

- [`makeAggregateSharedWorker.ts:57-86`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L57-L86) — reserves the closing gate before revocation and retains namespace exclusion through ordered cleanup.
- [`makeAggregateWorkerRuntime.ts:1526-1535`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L1526-L1535) — stops synchronization, clears authentication and awaits API notifications before detaching.
- [`AggregateBrowserSessionApi.ts:208-233`](../../../packages/browser/src/AggregateNode/AggregateBrowserSessionApi.ts#L208-L233) — caps one signed-out acknowledgement wait at one second.
- [`makeConnectedAggregateConnection.ts:497-536`](../../../packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts#L497-L536) — watches the authenticated database namespace selected from the delivered identity.

## Ticket issue, spend and strict resume

SystemRepo stores the random ticket’s `ticketHash`, `sessionFamily`, typed `admission` and thirty-second `expiresAt`.
Aggregate Actor and Service Actor admissions retain exact release coordinates, a session lock, verified claims and the issued Node identity. Actor `nodeId` may be null at ticket issuance. Protected Aggregate tickets bind `grantId` and the forwarded `x-zerospin-grant` carries that value to AggregateActorVersionChain. Command submission requires the complete producer tuple.

- [`systemRepoDbConfig.ts:97-104`](../../../packages/system-worker/src/SystemRepo/systemRepoDbConfig.ts#L97-L104) — declares the four ticket columns and unique hash.
- [`SessionAdmissionSchema.ts:1-57`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts#L1-L57) — defines the Service and Aggregate Actor admissions.

`createSessionWebSocketTicket` accepts an `ISessionAdmission` value, strictly
decodes it and validates the full authored lock, claims and verified userId
before generating the secret or its hash. Expiry cleanup and insertion share
one synchronous transaction. Ticket issuance validates already bound authority;
credential authentication belongs to the upstream Actor admission capability.

- [`createWebSocketTicket.ts:26-64`](../../../packages/system-worker/src/AggregateSessionApi/createWebSocketTicket/createWebSocketTicket.ts#L26-L64) — checks the current grant before binding the ticket.
- [`handleFetch.ts:77-98`](../../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts#L77-L98) — checks the protected grant again after spending the ticket. Revocation returns HTTP 401 and an unavailable check returns HTTP 503.
- [`forwardSessionSocket.ts:68-85`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L68-L85) — forwards the protected grant from the spent admission.
- [`validateSessionAdmission.ts:17-49`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/validateSessionAdmission.ts#L17-L49) — checks the Actor release binding and asks the owning Aggregate or Service release to validate the Actor session.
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
  participant worker as Service SharedWorker
  participant synchronization as ServiceNodeSynchronization
  participant sessionApi as sessionApi: ServiceSessionApi
  participant systemRepo as systemRepo: SystemRepo
  participant chain as chain: ServiceActorVersionChain
  participant node as node: ServiceNode
  worker->>sessionApi: sessionApi.createWebSocketTicket(...)
  sessionApi->>systemRepo: systemRepo.createSessionWebSocketTicket(...)
  systemRepo-->>sessionApi: single-use secret
  sessionApi-->>worker: ticket and claims
  worker->>systemRepo: new WebSocket(...)
  systemRepo->>systemRepo: consumeSessionWebSocketTicket(...)
  systemRepo->>chain: owner.fetch(...)
  chain-->>worker: initializing, then ready
  opt no durable Node checkpoint
    worker->>sessionApi: getSnapshot(...)
    worker->>node: initializeBaseline(...)
  end
  worker->>synchronization: resumeProgram(admission)
  synchronization->>chain: resume from installed checkpoint
  chain->>chain: replayServiceSocketCommands(...)
  chain-->>synchronization: tagged bounded commands
  chain-->>synchronization: replay-complete(public index, hash, outcome index)
  synchronization->>node: node.snapshot()
  node-->>synchronization: matching committed checkpoint
```

## Annotated workflow steps

1. Request a ticket through the freshly authorized session capability.
   - [`resolveServiceNode.ts:61-82`](../../../packages/browser/src/ServiceNode/resolveServiceNode.ts#L61-L82) — obtains a ticket with this attachment’s credentials and checks the verified claims.

2. Issue a ticket for the authorized Service release and user.
   - [`createWebSocketTicket.ts:61-76`](../../../packages/system-worker/src/ServiceSessionApi/createWebSocketTicket/createWebSocketTicket.ts#L61-L76) — requests a Service Actor admission with the full claims, lock and a null Node ID.

3. Retain only a random-secret hash with canonical admission and expiry.
   - [`createSessionWebSocketTicket.ts:44-74`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/createSessionWebSocketTicket.ts#L44-L74) — validates admission before random bytes/hash generation and returns the secret only after ticket retention.

4. Return the ticket through the authorized capability.
   - [`createWebSocketTicket.ts:78-85`](../../../packages/system-worker/src/ServiceSessionApi/createWebSocketTicket/createWebSocketTicket.ts#L78-L85) — returns the ticket, verified claims and environment.

5. Open only the matching ticket route.
   - [`openActorSocket.ts:30-49`](../../../packages/browser/src/Node/openActorSocket.ts#L30-L49) — opens the family-specific WebSocket route with the ticket as its only query parameter.
   - [`handleFetch.ts:29-55`](../../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts#L29-L55) — rejects invalid method/path, upgrade or ticket query before consumption.

6. Spend the matching-family ticket before decoding or forwarding.
   - [`handleFetch.ts:56-76`](../../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts#L56-L76) — selects the Service family and maps consumption refusal before forwarding.
   - [`consumeSessionWebSocketTicket.ts:30-59`](../../../packages/system-worker/src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts#L30-L59) — deletes one matching row before validating its retained admission, family and expiry.

7. Forward trusted admission to its exact selected owner.
   - [`forwardSessionSocket.ts:25-33`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L25-L33) — strips the credential query and caller trusted-prefix headers.
   - [`forwardSessionSocket.ts:36-67`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L36-L67) — derives the Service Actor Chain key and full trusted headers from the spent admission.
   - [`forwardSessionSocket.ts:97-113`](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts#L97-L113) — calls owner.fetch outside SQL and returns a failure response if forwarding fails.

8. Wait for the Actor Chain to signal readiness.
   - [`makeServiceWorkerRuntime.ts:251-278`](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts#L251-L278) — opens the Service socket and retains it on the verified attachment for synchronization.
   - [`openActorSocket.ts:57-77`](../../../packages/browser/src/Node/openActorSocket.ts#L57-L77) — waits for `ready` after `initializing` and rejects failed initialization.

9. Obtain the selected snapshot when the Node has no durable checkpoint.
   - [`makeServiceWorkerRuntime.ts:190-222`](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts#L190-L222) — requests the snapshot and checks the returned identity and baseline.

10. Install the fresh baseline before starting synchronization.
    - [`makeServiceWorkerRuntime.ts:968-980`](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts#L968-L980) — checks development history before calling `node.initializeBaseline`.

11. Hand the verified attachment to the synchronization driver.
    - [`makeServiceWorkerRuntime.ts:1018-1022`](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts#L1018-L1022) — starts `resumeProgram` for an online attachment.
    - [`ServiceNodeSynchronization.ts:333-371`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L333-L371) — reads the authoritative Node checkpoint, checks producer registration and takes the ready socket if available.

12. Resume from the installed public and private checkpoints.
    - [`ServiceNodeSynchronization.ts:462-484`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L462-L484) — sends Node ID, outcome index, Service index and disposition hash on the ready socket.

13. Enter replay only from the awaiting-resume phase.
    - [`onMessage.ts:25-60`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/onMessage.ts#L25-L60) — revalidates attachment/capabilities and dispatches strict resume only from awaiting-resume.

14. Deliver bounded private and public history from local rows or Archives.
    - [`replayServiceSocketCommands.ts:140-195`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/replayServiceSocketCommands.ts#L140-L195) — replays complete bounded public/private history and checks retained authority after Archive awaits.

15. Join replay to live after public/private coverage, with no await between the final logical-head/authority check, completion and live marker.
    - [`replayServiceSocketCommands.ts:196-225`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/replayServiceSocketCommands.ts#L196-L225) — rechecks current authority and the logical head before replay-complete and live installation in one synchronous turn.

16. Read Node metadata after ordered command retention.
    - [`ServiceNodeSynchronization.ts:485-520`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L485-L520) — serializes message handling and awaits each command retention.
    - [`ServiceNodeSynchronization.ts:650-654`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L650-L654) — snapshots the Node when replay-complete reaches that queue.

17. Accept completion only when all committed cursors match.
    - [`ServiceNodeSynchronization.ts:650-667`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L650-L667) — requires matching public index/hash/private prefix before synchronization becomes online.

Commands are accepted only in live phase. A synchronous claim permits one ordinary admission at a time; complete command authority binds actor version, full claims, session, Node and admitted contract. The admitted command must exactly equal immutable submitted input before admission acknowledgement. Closing invalidates late replies and deletes the connection lock. Admission acknowledgement and transport reconnect do not establish an execution `outcome`.

The Aggregate Actor protocol uses its bound Actor projection key and full admitted connection claims, with an Aggregate cursor, independent private prefix and hash-completion proof. Actor socket forwarding carries the selected lock and `x-zerospin-claims`; the receiving Chain validates lock Actor name/version against its bound key.

- [`onConnect.ts:43-77`](../../../packages/system-worker/src/aggregateSessionChain/onConnect/onConnect.ts#L43-L77) — checks the selected lock and claims against the bound Actor key and retains the forwarded grant.
- [`admitAggregateSessionCommand.ts:28-58`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts#L28-L58) — binds the submitted command to the Actor key, full connection claims, session and Node before admission.
- [`admitAggregateSocketCommand.ts:61-82`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSocketCommand.ts#L61-L82) — propagates access failures separately from command rejection so an outage leaves the original retryable.
- [`replayAggregateSocketCommands.ts:133-149`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts#L133-L149) — sends `state-required` if the connection lacks retained capabilities at resume.
- [`replayAggregateSocketCommands.ts:203-217`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts#L203-L217) — rechecks the grant and connection after reading each replay page. If the connection lost its capabilities, replay stops without sending a frame.
- [`AggregateSessionChain.ts:205-234`](../../../packages/system-worker/src/aggregateSessionChain/AggregateSessionChain.ts#L205-L234) — checks each distinct protected grant once per live batch after history commits.

Actor connection state stores full admitted `claims` under its bound Actor projection key. Private Node replay validates caller Actor name/version against that key before comparing full claims, session name and Node ID.

- [`getBrowserCommands.ts:93-100`](../../../packages/system-worker/src/aggregateSessionChain/getBrowserCommands/getBrowserCommands.ts#L93-L100) — rejects a mismatched private recovery caller.
- [`getBrowserCommands.ts:164-175`](../../../packages/system-worker/src/aggregateSessionChain/getBrowserCommands/getBrowserCommands.ts#L164-L175) — matches private resolutions to the bound session and claims.

Actor history activation remains available when its authored release is removed,
but retained socket capabilities do not outlive current authored authority.
Aggregate capability reads resolve the exact release, Actor/path, full claims and
selected ordinary contracts/models before disclosure, including after hibernation
or an Archive await. Service retains its corresponding current-release checks.
SystemRepo's existing admission validation remains responsible for newly forwarded
connections.

- [`readAggregateConnectionCapabilities.ts:23-114`](../../../packages/system-worker/src/aggregateSessionChain/readAggregateConnectionCapabilities.ts#L23-L114) — selects the attachment schema and checks current Actor declaration/identity authority before using retained selections.

Arrays, untagged fallback messages, old cursor fields and external responses on ordinary push are rejected.

## Lifetime and failure boundaries

One attempt owns listeners, handshake timeout, socket, cancellation and ordered delivery work. Stop first invalidates admission/reconnect work, cancels owned waits and drains tracked callbacks. Final capability publication rechecks lifetime identity; stale work cannot restore readiness. The replica receiver commits coherent view/local resolution changes before publication and preserves telemetry in its store updater. Subscription failure withdraws readiness; offline availability can retain local staging when the Node is still usable.

Server deployment preflight checks fixed storage schemas. [Connected Node upgrades](../../adrs/027-connected-browser-node-storage-upgrades.md) preserve queued commands under their existing identity. A replacement grant requires a fresh Node. See [claims and admission](./Identity.md) and [browser session bootstrap](./bootstrapBrowserSession.md).
