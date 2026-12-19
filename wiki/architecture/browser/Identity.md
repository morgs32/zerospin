---
title: Session Claims and Admission
updated: 2026-12-18
sources:
  - path: packages/browser/src/fetchAggregateSessionSnapshot.ts
    sha: 4bf91daa00eb9487b1dc4fb248e53d5435995d77
    lines: 1-85
  - path: packages/browser/src/fetchServiceSessionSnapshot.ts
    sha: 949c131f85a9b43e376811bbb238b59d5e2eec8e
    lines: 52-73
  - path: packages/system-worker/src/AggregateApi/authenticate/authenticate.ts
    sha: ecade01acafc796f748e1fcc230d9041046cbbe3
    lines: 1-48
  - path: packages/system-worker/src/ServiceApi/admit/admit.ts
    sha: 40baf555b9303a48bcf81df33fd7ad3f6a21fa3b
    lines: 25-51
  - path: packages/system-worker/src/AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.ts
    sha: 48e91c0ab718f969624b71d6e5e1c26ec02af950
    lines: 27-47
  - path: packages/system-worker/src/AggregateApi/authenticate/authenticateAggregate/utils/authenticateAggregateClaims.ts
    sha: 471f4be2572b959928cc8b2de4896c6d480ecff4
    lines: 61-77
  - path: packages/system-worker/src/ServiceApi/admit/admitService/admitService.ts
    sha: ac8b15ece9e03084c9fec51297005bf09616f9b6
    lines: 19-35
  - path: packages/system-worker/src/AggregateAccessApi/openSession/openSession.ts
    sha: 7b516f311e731a2cb27afa91348632f88c04148a
    lines: 1-118
  - path: packages/owner-release-worker/src/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession.ts
    sha: f929c87f20e29decc733e6a1923a6272bc7b1b42
    lines: 1-172
  - path: packages/system-worker/src/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.ts
    sha: b7e19f7c34444975382aa43a8bb676d3d84f3b57
    lines: 33-88
  - path: packages/system-worker/src/ServiceAccessApi/authorize/authorize.ts
    sha: db7b16f54eb69d82d523df1888537871f14f9bcc
    lines: 48-86
  - path: packages/system-worker/src/AggregateSessionApi/getSnapshot/getSnapshot.ts
    sha: b350bd44f288a9fb157a75397183e422000f2818
    lines: 1-105
  - path: packages/system-worker/src/ServiceSessionApi/getSnapshot/getSnapshot.ts
    sha: 9f101e195437697fd3bf4ec05e9c723d330d481e
    lines: 30-67
  - path: packages/core/src/identity/actorClaimsSchema.ts
    sha: a29006b8646691da4c6eff920fe9e6b9dca08d83
    lines: 7-30
  - path: packages/browser/src/AggregateNode/makeAggregateNodeDefinition.ts
    sha: 3f83e16bcb824f8e8d0a462b54f1a04694bcf153
    lines: 1-34
  - path: packages/browser/src/ServiceNode/makeServiceNodeDefinition.ts
    sha: b382fbf0c243323d13a71b5050070543125aa2c5
    lines: 1-24
  - path: packages/core/src/Node/sessionKey.ts
    sha: 363afd63ed75a92e4823da55c8772c8f58fb9310
    lines: 1-29
  - path: packages/browser/src/AggregateNode/resolveAggregateNode.ts
    sha: f985b9044683513e4206047269029fc6af752589
    lines: 41-137
  - path: packages/browser/src/ServiceNode/resolveServiceNode.ts
    sha: 16bc8fe9cecbb13ecd6b0a5e98edc7dbbef550eb
    lines: 61-82
  - path: packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts
    sha: 417ac4516f7fa186d6fac21d0b59a17424f2bd55
    lines: 162-231
  - path: packages/browser/src/ServiceNode/makeServiceSharedWorker.ts
    sha: a953529298160c2e4bc0800c7580e6414caf583d
    lines: 179-252
  - path: packages/browser/src/makeConnectedAggregateSession.ts
    sha: c627a7e8b57e9174ae6863ce6783ba0cff77fd29
    lines: 196-249
  - path: packages/browser/src/makeConnectedServiceSession.ts
    sha: 4bd57e9a9c185bd28e3e09d2789537c233be4582
    lines: 174-220
  - path: packages/system-worker/src/ServiceApi/admit/admitService/utils/authenticateServiceClaims.ts
    sha: 7bc306fd0f7acd2d08b73900cf239e1d2c1edbd0
    lines: 30-56
  - path: packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts
    sha: 6532357f8a0f1ba4936aa4083c5c1b5d615aa8dc
    lines: 248-1246
  - path: packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts
    sha: 925d7dbde152ae463494e1445d3ab05b8963a597
    lines: 190-878
  - path: packages/system-worker/src/ServiceAccessApi/authorize/authorizeServiceSession/authorizeServiceSession.ts
    sha: 5bf27056a4ec92911ad4fa289e3863ee5ab491b7
    lines: 29-42
  - path: packages/system-worker/src/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.ts
    sha: c81157ba71749d25f6ed270c5df33015a1373cab
    lines: 52-96
  - path: packages/system-worker/src/serviceProjection/captureServiceSnapshot.ts
    sha: c4fd975dc49bb1fd2a1888a308b547363f611f13
    lines: 48-122
  - path: packages/system-worker/src/serviceProjection/readServiceResources.ts
    sha: 35ca40b649b0a986ad19d80aae50c6b65087d8a5
    lines: 14-20
  - path: packages/system-worker/src/sessionLockValidation/requireSupportedSessionLock.ts
    sha: cf9082aefc7c09a01fd1c8e2de8c5a74fb5cfbbf
    lines: 39-49
  - path: packages/browser/src/sessionReplica/makeServiceReplicaReceiver.ts
    sha: 0a9572c146973c890375083e7752f73cc7421138
    lines: 1-380
  - path: packages/core/src/serviceSession/installServiceNodeView.ts
    sha: f794eb6511567508aaba8ae3fba66139a76c16d6
    lines: 1-243
  - path: packages/core/src/ServiceNode/acceptServiceOriginalTx.ts
    sha: 183cba647d84c0231e3ce7c11ef8d34bbbd325d3
    lines: 1-120
  - path: packages/browser/src/Node/makeNodeAuthentication.ts
    sha: 13cfdcbd2ae6f55081a31b2c934c6c8ab3243243
    lines: 30-166
  - path: packages/browser/src/Node/runNodeNetwork.ts
    sha: 8d59dde3c7470a9a6d6bc915ce19ed41e1357a25
    lines: 34-86
  - path: packages/browser/src/Node/NodeErrors.ts
    sha: b0ce7be2510106c99d7eb69b67c4b594faf50c37
    lines: 32-64
  - path: packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts
    sha: b270a12eb6517b5c93e160d28f863475dc385a5e
    lines: 360-391
  - path: packages/browser/src/ServiceNode/makeConnectedServiceConnection.ts
    sha: 6e5ffbc23c5e6757a4c6a2d3577473e11c99383c
    lines: 287-543
  - path: packages/browser/src/AggregateNode/aggregateNodeNetwork.ts
    sha: b4b16f36c24a74e09c49cfffb2a77e9e0bbe8abb
    lines: 104-116
  - path: packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts
    sha: 8942853d7388e48f05e5a628b21e03c06bf1d0aa
    lines: 45-90
  - path: packages/core/src/aggregateSession/makeInitializedAggregateSession.ts
    sha: 2982046f5165343549275fcacbf7bd01292ead38
    lines: 65-91
  - path: packages/core/src/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema.ts
    sha: 857434b05f281f3052fd622995c8fcf13e12716b
    lines: 41-56
  - path: packages/browser/src/AggregateNode/aggregateNodeRequest.ts
    sha: 820fe42ab0fbf98b24b4ac17a38cd83e3e68bf45
    lines: 16-19
  - path: packages/browser/src/ServiceNode/serviceNodeRequest.ts
    sha: 540ba22600fab4217b1e49c7477f7a535e44c7d2
    lines: 16-18
  - path: packages/browser/src/sharedWorkerNames.ts
    sha: 1928dbb3ee7a3787864ad2983ef295fcb006adb4
    lines: 7-27
  - path: packages/browser/src/Node/nodeStorageNamespaces.ts
    sha: a3cd33f1f1da46d27a39e92da5c488a3ee29d5ea
    lines: 1-6
  - path: packages/browser/src/ServiceNode/ServiceBrowserSessionApi.ts
    sha: 3d62cd506dd71d9115fe8fda890c41966debead5
    lines: 155-186
  - path: packages/core/src/aggregateSession/make/makeAggregateSessionLock.ts
    sha: 2cfda4c9814f01a5fbc133cb24fa85743320eea3
    lines: 9-22
  - path: packages/core/src/serviceSession/make/makeServiceSessionLock.ts
    sha: 77fb93d819d2dcb5f8897a2c4b4d87b94d491f53
    lines: 10-15
  - path: packages/core/src/system/project/projectSessionFacts.ts
    sha: a3797ac35f324bec1b9b86103967f2938ed1d120
    lines: 7-28
  - path: packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts
    sha: c0fbe97d9e0a7bf082b8269f2af23451d8bcae11
    lines: 103-150
  - path: packages/owner-release-worker/src/ServiceVersionRepo/authorizeServiceSession/authorizeServiceSession.ts
    sha: 4731b80916c4cce2bc78abca272fbd490cd4883f
    lines: 37-85
  - path: packages/browser/src/connectedUser.ts
    sha: 5453bf9bd447949b7b06199d5cfa7822ff8bfdaa
    lines: 94-112
  - path: packages/browser/src/Node/sessionDiscovery.ts
    sha: 36104f3d1b67ded3152b7c589463a0519b51c91f
    lines: 68-175
  - path: packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts
    sha: 84528f2780cf7c98c0007ab3acc1a9be82326212
    lines: 184-189
  - path: packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts
    sha: 0d93e0c8b2f8cb9e2e687457b5ec2f13d19e7c13
    lines: 168-173
---

# Session claims and admission

A connected Actor authenticates a user and returns complete claims. Aggregate claims include the verified `userId` and requested `aggregateId`. Service claims include `userId`. The projection belongs to that user within the owner and exact Actor release. Additional claims can distinguish commands, authorization and private results for sessions that share the projection.

AggregateApi and ServiceApi accept credentials for the selected Actor release. Zerospin validates the full claims returned by each authentication. Aggregate authentication also compares the returned Aggregate ID with the request. Session authorization runs separately before issuing the session capability. Connected session definitions use the framework’s base claims schema by default. A session can declare a complete claims schema when it consumes additional claims. Standalone Aggregate sessions declare their own local claims when those differ from the connected defaults.

- [`authenticateAggregate.ts:27-47`](../../../packages/system-worker/src/AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.ts#L27-L47) — resolves the exact Actor and retains complete encoded claims.
- [`admitService.ts:19-35`](../../../packages/system-worker/src/ServiceApi/admit/admitService/admitService.ts#L19-L35) — authenticates the selected Service Actor and returns full encoded claims.
- [`authenticateAggregateClaims.ts:61-77`](../../../packages/system-worker/src/AggregateApi/authenticate/authenticateAggregate/utils/authenticateAggregateClaims.ts#L61-L77) — requires claims to match the requested Aggregate ID before encoding all claims.
- [`authenticateServiceClaims.ts:30-56`](../../../packages/system-worker/src/ServiceApi/admit/admitService/utils/authenticateServiceClaims.ts#L30-L56) — authenticates credentials and encodes the strictly validated callback result.

[ADR 017](../../adrs/017-admission-without-durable-audit.md) retires the former audit gate without treating optional diagnostics as equivalent durable history. [Plan 222](../../archive/plans/222-plan-remove-system-log-repo-and-admission-audit.md) records scoped verification completed on 2026-10-23: actual public Aggregate/Service admission, authorization and snapshots preserve complete claims and verified userIds while diagnostic delivery defects. The public wire error omits authored Cause detail, which remains in local capture. These Workerd invocations do not establish network RPC transport. Hosted-provider and browser lifecycle proof retain their separate scope.

Session locks contain the session name, exact Actor name/version, and selected model and ordinary contract names/versions. Owner coordinates travel beside the lock. Locks contain no schema shapes, indexes or claims codecs; the addressed owner release resolves the selected native declarations before comparison. Aggregate mapped bindings lock the public original, and external commands remain server-owned. Authors must advance declaration versions when changing shape or behavior: reusing the same identities no longer produces a different lock merely because the schema changed.

- [`makeAggregateSessionLock.ts:9-22`](../../../packages/core/src/aggregateSession/make/makeAggregateSessionLock.ts#L9-L22) — projects the Aggregate session name, Actor identity and selected members.
- [`makeServiceSessionLock.ts:10-15`](../../../packages/core/src/serviceSession/make/makeServiceSessionLock.ts#L10-L15) — projects the corresponding Service Actor identity and selected members.
- [`projectSessionFacts.ts:7-28`](../../../packages/core/src/system/project/projectSessionFacts.ts#L7-L28) — retains only model/contract names and versions from the native declarations.
- [`validateAggregateSessionLock.ts:33-59`](../../../packages/system-worker/src/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.ts#L33-L59) — resolves the exact Actor and selected members before comparing its canonical lock.
- [`validateServiceSessionLock.ts:52-96`](../../../packages/system-worker/src/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.ts#L52-L96) — resolves the Service Actor and selected members before comparing its canonical lock.

Aggregate Actor snapshots expose flat `actorName`, `actorVersion` and full encoded `claims`. `aggregateNodeNetwork` checks the response Actor release against the requested lock; Node authentication uses those actual claims. Requests between the session API and projection/history Repos carry flat caller Actor fields so each receiving Repo can compare them with its bound key before reading resources or private completion history. Local completion comparisons then use full claims, session name and Node ID within that validated Actor projection. The initialized Actor session checks the Actor name and version against its immutable definition and retains decoded `claims` and detached `encodedClaims` separately. Actor snapshots and Actor execution do not retain an origin object. The declaration-shaped `aggregateSessionLock.origin` still identifies the selected Actor declaration; it does not carry runtime Actor claims.

- [`aggregateNodeNetwork.ts:104-116`](../../../packages/browser/src/AggregateNode/aggregateNodeNetwork.ts#L104-L116) — compares flat snapshot Actor name/version and session/aggregate release with the requested lock.
- [`getSnapshot.ts:45-90`](../../../packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts#L45-L90) — rejects mismatched caller Actor/aggregate identity and claims outside the bound projection before capture.
- [`AggregateActorCommandSchema.ts:41-56`](../../../packages/core/src/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema.ts#L41-L56) — defines Actor snapshots with required flat Actor name/version, actual encoded claims, optional `grantId` and private resolution prefix.
- [`makeInitializedAggregateSession.ts:65-91`](../../../packages/core/src/aggregateSession/makeInitializedAggregateSession.ts#L65-L91) — checks the Actor binding and keeps independent copies of the session claims.

## Trigger

1. The page connects using the known declaration/backend scope, plus requested aggregate ID for Aggregate sessions. Its admission provider remains on the page.
   - [`aggregateNodeRequest.ts:16-19`](../../../packages/browser/src/AggregateNode/aggregateNodeRequest.ts#L16-L19) — hashes the complete Aggregate request and requested aggregate ID without credentials or verified claims.
   - [`serviceNodeRequest.ts:16-18`](../../../packages/browser/src/ServiceNode/serviceNodeRequest.ts#L16-L18) — hashes the complete Service request for host routing.
2. The SharedWorker verifies the declaration, routing key and selected login revision. Each online attachment supplies its own credentials.
   - [`makeAggregateSharedWorker.ts:162-183`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L162-L183) — checks declaration/routing scope before discovery and credential acquisition.
   - [`makeServiceSharedWorker.ts:179-200`](../../../packages/browser/src/ServiceNode/makeServiceSharedWorker.ts#L179-L200) — performs the corresponding Service request validation before discovery.
3. The worker checks the ticket’s verified claims against the selected user and derives the Node identity. A fresh Node waits for Actor readiness before requesting its snapshot.
   - [`resolveAggregateNode.ts:92-123`](../../../packages/browser/src/AggregateNode/resolveAggregateNode.ts#L92-L123) — checks the user and includes the protected grant in the Aggregate identity.
   - [`resolveServiceNode.ts:61-82`](../../../packages/browser/src/ServiceNode/resolveServiceNode.ts#L61-L82) — verifies the user and full claims before selecting a Service Node.

The service sequence shows the release, actor and session gates. Aggregate access
delegates authorization to its exact AggregateVersionRepo and requests the parallel
AggregateActorVersionRepo snapshot, which verifies exact publication and bounded
private history in its separate Chain. For an Actor with `sessionAccess`, AggregateVersionRepo
catches up through a fixed finalized prefix before authorization and again
before checking the verified user's access. [AggregateChain binds the
grant](../server/SelectedViews.md#protected-aggregate-access) across releases.
AggregateActorVersionRepo captures its own committed projection checkpoint.
Authored explicit commands retain their normal
command-result workflow.

```mermaid
sequenceDiagram
  autonumber
  participant fetchServiceSessionSnapshot
  participant gatewayApi as gatewayApi: GatewayApi
  participant serviceApi as serviceApi: ServiceApi
  participant accessApi as accessApi: ServiceAccessApi
  participant authorizeServiceSession
  participant validateServiceSessionLock
  participant serviceRepo as serviceRepo: ServiceVersionRepo
  participant sessionApi as sessionApi: ServiceSessionApi
  participant view as view: ServiceActorVersionRepo
  fetchServiceSessionSnapshot->>gatewayApi: gatewayApi.service(...)
  fetchServiceSessionSnapshot->>serviceApi: serviceApi.admit(...)
  serviceApi-->>fetchServiceSessionSnapshot: admitted accessApi
  fetchServiceSessionSnapshot->>accessApi: accessApi.authorize(...)
  accessApi->>authorizeServiceSession: authorizeServiceSession(...)
  authorizeServiceSession->>serviceRepo: serviceRepo.authorizeServiceSession(...)
  serviceRepo->>validateServiceSessionLock: validateServiceSessionLock(...)
  validateServiceSessionLock-->>serviceRepo: canonical lock, session spec and Actor
  serviceRepo-->>authorizeServiceSession: authorized session lock in RPC envelope
  authorizeServiceSession-->>accessApi: canonical session lock
  accessApi-->>fetchServiceSessionSnapshot: authorized sessionApi
  fetchServiceSessionSnapshot->>sessionApi: sessionApi.getSnapshot(...)
  sessionApi->>view: view.getSnapshot(...)
  view-->>sessionApi: selected resources, actual checkpoint, private prefix, claims
  sessionApi-->>fetchServiceSessionSnapshot: decoded coherent snapshot
```

## Annotated workflow steps

1. Select the exact service release through the gateway.
   - [`fetchServiceSessionSnapshot.ts:52-59`](../../../packages/browser/src/fetchServiceSessionSnapshot.ts#L52-L59) — The gateway binding includes publishable key, system, service name and exact version.

2. Submit credentials with the lock’s Actor name and version.
   - [`fetchServiceSessionSnapshot.ts:60-64`](../../../packages/browser/src/fetchServiceSessionSnapshot.ts#L60-L64) — Admission adds exact actorName and actorVersion to the provider request.

3. Return an access capability only after admitted claims are established.
   - [`admit.ts:25-51`](../../../packages/system-worker/src/ServiceApi/admit/admit.ts#L25-L51) — callActorRelease authenticates locally or through the release Worker. Success binds the owner, Actor and claims to ServiceAccessApi.

4. Authorize the named session and its complete lock.
   - [`fetchServiceSessionSnapshot.ts:65-68`](../../../packages/browser/src/fetchServiceSessionSnapshot.ts#L65-L68) — The access capability receives sessionName and serviceSessionLock.

5. Bind authorization to the admitted actor and full claims.
   - [`authorize.ts:48-74`](../../../packages/system-worker/src/ServiceAccessApi/authorize/authorize.ts#L48-L74) — The capability checks the claims and Actor binding before passing the admitted identity and exact release to the authorization helper.

6. Route the authorization request to the exact Service release.
   - [`authorizeServiceSession.ts:29-40`](../../../packages/system-worker/src/ServiceAccessApi/authorize/authorizeServiceSession/authorizeServiceSession.ts#L29-L40) — selects ServiceVersionRepo and sends the supplied lock, session name and admitted claims.

7. Validate the lock at the owner before accessing its state.
   - [`authorizeServiceSession.ts:37-46`](../../../packages/owner-release-worker/src/ServiceVersionRepo/authorizeServiceSession/authorizeServiceSession.ts#L37-L46) — calls `validateServiceSessionLock` before deciding whether the Actor has an authorization callback.

8. Return the canonical session selection.
   - [`validateServiceSessionLock.ts:62-96`](../../../packages/system-worker/src/ServiceAccessApi/authorize/authorizeServiceSession/validateServiceSessionLock/validateServiceSessionLock.ts#L62-L96) — projects the selected declarations and compares the complete lock before returning the lock, session spec and Actor.

9. Return the canonical lock after authorization.
   - [`authorizeServiceSession.ts:43-85`](../../../packages/owner-release-worker/src/ServiceVersionRepo/authorizeServiceSession/authorizeServiceSession.ts#L43-L85) — returns the lock directly for an Actor without a callback. Otherwise the owner decodes the claims and runs the callback against its models first.

10. Propagate the result to the access capability.
    - [`authorizeServiceSession.ts:41-42`](../../../packages/system-worker/src/ServiceAccessApi/authorize/authorizeServiceSession/authorizeServiceSession.ts#L41-L42) — `readRpcEnvelope` returns the authorized lock or propagates the refusal.

11. Construct the authorized session capability.
    - [`authorize.ts:75-86`](../../../packages/system-worker/src/ServiceAccessApi/authorize/authorize.ts#L75-L86) — The capability retains the owner release, session, full verified claims and checked lock.

12. Request its authenticated snapshot.
    - [`fetchServiceSessionSnapshot.ts:70-73`](../../../packages/browser/src/fetchServiceSessionSnapshot.ts#L70-L73) — Snapshot requests include nullable Node identity for private-prefix capture.

13. Delegate snapshot capture to the sole selected owner.
    - [`getSnapshot.ts:30-50`](../../../packages/system-worker/src/ServiceSessionApi/getSnapshot/getSnapshot.ts#L30-L50) — The key includes Actor name/version and verified userId; view.getSnapshot receives the admitted lock, full claims, session and Node.

14. Return the current committed graph and actual checkpoint together.
    - [`captureServiceSnapshot.ts:60-122`](../../../packages/system-worker/src/serviceProjection/captureServiceSnapshot.ts#L60-L122) — captures local selected resources/checkpoint N, publishes through N, verifies the separate Chain's exact index/hash and recovers private completion through N while preserving encoded claims without progress RPCs.

15. Decode the owner snapshot at the RPC boundary.
    - [`getSnapshot.ts:51-67`](../../../packages/system-worker/src/ServiceSessionApi/getSnapshot/getSnapshot.ts#L51-L67) — Schema.toType validates the native snapshot once and the public method returns its Success envelope.

## Complete identity and lock acceptance

- [`readServiceResources.ts:14-20`](../../../packages/system-worker/src/serviceProjection/readServiceResources.ts#L14-L20) — binds the verified userId to the Service Actor’s captured selections.
- [`captureServiceSnapshot.ts:48-62`](../../../packages/system-worker/src/serviceProjection/captureServiceSnapshot.ts#L48-L62) — checks the bound userId and validates the original full encoded claims.

`requireSupportedSessionLock` makes one whole-lock structural comparison. Only after it fails does a diagnostic walk identify the first differing field. Model/contract availability selection remains a separate step: unsupported names or versions cannot masquerade as a changed definition. Service selection accepts current public declarations from the exact actor; aggregate selection preserves its explicit historical contract availability rules.

`validateAggregateSessionLock` returns the canonical projected session definition with the already validated Actor `origin` branch retained in its lock after whole-lock equality succeeds.

- [`validateAggregateSessionLock.ts:79-88`](../../../packages/system-worker/src/AggregateVersionRepo/authorizeAggregateSession/validateAggregateSessionLock.ts#L79-L88) — retains canonical session fields and the validated Actor lock origin in the returned session spec.

A live browser instance retains a detached copy of its first verified full claims across disposal and reinitialization. Later proof must match before capability publication. Changed full claims require a new instance, even when both sessions share the same user projection. Node identity includes the owner, Actor, session, lock and full claims.
A protected AggregateNode also binds the ticket's `grantId`. An explicitly
offline open uses the previously verified identity. On reconnect a changed
grant requires [fresh entry](./SessionWebSocket.md#actor-readiness-and-reconnect)
even if all claims match.

- [`resolveAggregateNode.ts:41-56`](../../../packages/browser/src/AggregateNode/resolveAggregateNode.ts#L41-L56) — reconstructs the offline definition with the stored grant.
- [`resolveAggregateNode.ts:58-68`](../../../packages/browser/src/AggregateNode/resolveAggregateNode.ts#L58-L68) — records the grant version before authentication so a late refusal cannot invalidate a newer grant.
- [`resolveAggregateNode.ts:99-137`](../../../packages/browser/src/AggregateNode/resolveAggregateNode.ts#L99-L137) — includes the ticket grant in the online Node identity and retries once with fresh credentials if concurrent grant observations disagree.

The Service tab replica derives service, Actor and session names from its bound
release, and command claims from its frozen full admitted identity. Its command
rows therefore omit those repeated fields. ServiceNode's ten-column command rows
also omit those fixed SQL copies and source contractVersion. Its immutable bound
definition and exact selected contract reconstruct complete names, full encoded
claims and source version for original protocol input, retry, recovery and dispatch.
New-original admission checks own registry membership, canonical command name and
exact incoming version before writes; full identity changes are rejected. Exact
retry compares all reconstructed input before current readiness/blocked/allocation
guards. ServiceNode has one complete-claims storage binding, with no standalone
Aggregate different-claims exception. Coherent view replacement, uncovered-local replay
and pending-command handoff use the same privately retained encoded claims.
Staging and validation decode fresh claims from that binding, and handoff retains
access to it while the public initialized capability is withdrawn. Mutable UI
state and a newly invoked credentials provider cannot supply command identity.

- [`makeServiceReplicaReceiver.ts`](../../../packages/browser/src/sessionReplica/makeServiceReplicaReceiver.ts) — freezes full encoded claims and passes them into coherent view installation.
- [`installServiceNodeView.ts`](../../../packages/core/src/serviceSession/installServiceNodeView.ts) — validates identity and compact coverage before replacing resources and replaying uncovered local input.
- [`acceptServiceOriginalTx.ts`](../../../packages/core/src/ServiceNode/acceptServiceOriginalTx.ts) — validates complete bound identity and exact selected original name/version before new writes.

- [`requireSupportedSessionLock.ts:39-49`](../../../packages/system-worker/src/sessionLockValidation/requireSupportedSessionLock.ts#L39-L49) — Acceptance uses one isEqual; a mismatch yields only the first-difference refusal.
- [`sessionKey.ts`](../../../packages/core/src/Node/sessionKey.ts) — Canonical hashing binds complete supplied identity.
- [`makeConnectedAggregateSession.ts:196-249`](../../../packages/browser/src/makeConnectedAggregateSession.ts#L196-L249) — The concrete aggregate instance retains its first verified full claims.
- [`makeConnectedServiceSession.ts:174-220`](../../../packages/browser/src/makeConnectedServiceSession.ts#L174-L220) — The service instance retains the same assertion across disposable lifetimes.

## Connected routing and authenticated storage

A connected `routingKey` selects a SharedWorker host for the declaration,
backend request and requested Aggregate ID when applicable. Each attachment
verifies its ticket independently. The authenticated `sessionKey` selects
the Node's database and lease. Different full claims or a different
`grantId` select separate storage even within the same host.

- [`sharedWorkerNames.ts:7-27`](../../../packages/browser/src/sharedWorkerNames.ts#L7-L27) — constructs connected host names from routing keys while Standalone keeps its session-key name.
- [`makeAggregateSharedWorker.ts:184-208`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L184-L208) — derives the authenticated key, checks revocation and reserves only that identity entry.
- [`nodeStorageNamespaces.ts:1-6`](../../../packages/browser/src/Node/nodeStorageNamespaces.ts#L1-L6) — uses the session key within the Aggregate or Service namespace.

Each online attachment authenticates with its own provider before joining a Node. `makeNodeAuthentication` still races proven providers for future reconnects; that shared provider mechanism cannot establish an incoming attachment's initial authority. Fresh storage installs the baseline once. Retained storage keeps its Node ID, original commands and checkpoint; recovery still requests a producer-specific snapshot when it needs the private completion prefix.

- [`makeAggregateWorkerRuntime.ts:1010-1036`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L1010-L1036) — registers a proved attachment's provider and selects its initial proof unless recovery invalidated it.
- [`makeServiceWorkerRuntime.ts:854-878`](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts#L854-L878) — preserves Service's corresponding reconnect provider and initial-proof distinction.
- [`makeAggregateWorkerRuntime.ts:248-296`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L248-L296) — uses the retained Node ID or reserves a fresh protected producer, then checks the snapshot grant, identity, checkpoint and private prefix.
- [`makeServiceWorkerRuntime.ts:190-222`](../../../packages/browser/src/ServiceNode/makeServiceWorkerRuntime.ts#L190-L222) — validates the Service recovery snapshot with the retained producer's private completion prefix.

## Offline resolution and recovery

Connected browser sessions share one selected user per origin. IndexedDB holds
their stable user ID and a login revision. A switch or clear advances the
revision and removes every resume reference in the same transaction. Other tabs
and connected SharedWorker hosts observe the change. A mounted facade remains
bound to its original revision.

For an online attachment, the selected Actor authenticates fresh credentials.
The browser matches the ticket's verified `claims.userId` to the selection.
For a protected Aggregate, `resolveAggregateNode` calls
`aggregateSessionDiscovery.observeGrant` with the verified `grantId`,
`sessionKey` and claims **before the first snapshot reaches disk**.
This lets revocation find storage even if the attachment fails during
replay. After successful synchronization, `remember` publishes the offline
reference under the same login revision. An explicitly offline open
requires this reference. A new partition requires online proof.

- [`connectedUser.ts:94-112`](../../../packages/browser/src/connectedUser.ts#L94-L112) — advances the login revision and clears references in the same transaction before notifying other tabs.
- [`aggregateSessionDiscovery.ts:103-150`](../../../packages/browser/src/AggregateNode/aggregateSessionDiscovery.ts#L103-L150) — checks the selected revision and grant version before indexing storage.
- [`makeAggregateWorkerRuntime.ts:1231-1246`](../../../packages/browser/src/AggregateNode/makeAggregateWorkerRuntime.ts#L1231-L1246) — calls `remember` when publishing the synchronized attachment.
- [`sessionDiscovery.ts:136-175`](../../../packages/browser/src/Node/sessionDiscovery.ts#L136-L175) — checks the login revision, user and grant when publishing the reference.
- [`sessionDiscovery.ts:68-85`](../../../packages/browser/src/Node/sessionDiscovery.ts#L68-L85) — resolves offline access only through the selected user’s stored reference.

An explicitly offline attachment registers no credential provider. When every attachment is offline, the host stops synchronization and keeps the local view available. If a live online attachment loses network connectivity, AggregateNodeSynchronization and ServiceNodeSynchronization close their sockets and can retry when the connection returns. Credential deadlines and unavailable providers also keep synchronization nonterminal while fresh authentication cannot complete. On reconnect, the existing authentication and snapshot/ticket checks precede an open command socket; explicit refusals retain their existing rejection behavior.

- [`AggregateNodeSynchronization.ts:184-189`](../../../packages/browser/src/AggregateNode/AggregateNodeSynchronization.ts#L184-L189) — closes the old socket, publishes offline synchronization and schedules retry without calling a credential provider.
- [`ServiceNodeSynchronization.ts:168-173`](../../../packages/browser/src/ServiceNode/ServiceNodeSynchronization.ts#L168-L173) — closes the old socket, publishes offline synchronization and schedules retry without calling a credential provider.

Cold activation binds selections from the projection’s immutable owner and user address. Server deployment preflight checks fixed storage before activation. Connected Node upgrades preserve queued commands under their existing binding, as specified in [ADR 027](../../adrs/027-connected-browser-node-storage-upgrades.md). [Session WebSocket](./SessionWebSocket.md) covers ticket use and private replay.

## Authentication deadlines and publication fences

`makeNodeAuthentication` bounds each attached credentials provider independently to five seconds. The timer stops when credentials arrive; verification has its own deadline. An expired provider remains tracked until its Promise settles, so another round cannot duplicate it and its late credentials cannot start verification. One frozen provider cannot hide another provider's successful verification or a concrete backend refusal. Matching verification still compares the complete identity and generation before binding a capability.

- [`makeNodeAuthentication.ts:30-42`](../../../packages/browser/src/Node/makeNodeAuthentication.ts#L30-L42) — owns provider/pending maps and defaults the independent credentials timer to 5,000 ms.
- [`makeNodeAuthentication.ts:92-132`](../../../packages/browser/src/Node/makeNodeAuthentication.ts#L92-L132) — retains outstanding providers, expires credentials acquisition and refuses late verification.
- [`makeNodeAuthentication.ts:134-166`](../../../packages/browser/src/Node/makeNodeAuthentication.ts#L134-L166) — compares full verified identity and generation before selecting a successful provider.

Local discovery/snapshot preparation and backend network work have separate ownership. `runNodeNetwork` bounds the snapshot/ticket RPC to ten seconds and reports sanitized endpoint, operation and timeout diagnostics. `NodeErrors` distinguishes credentials timeout, local preparation timeout, backend timeout/unreachable and absence of a usable provider. These typed diagnostics contain no credentials or query values. The app chooses offline mode explicitly. Failed credential acquisition or snapshot verification preserves the selected user.

- [`runNodeNetwork.ts:34-86`](../../../packages/browser/src/Node/runNodeNetwork.ts#L34-L86) — classifies network failures and applies the backend RPC deadline with sanitized endpoint/operation metadata.
- [`NodeErrors.ts:32-64`](../../../packages/browser/src/Node/NodeErrors.ts#L32-L64) — declares typed public diagnostics for the separate availability failures.

The tab’s connected-worker startup deadline ends after host readiness and artifact/version validation. Identity-specific namespace acquisition occurs later during attachment with a separate fifteen-second storage ownership deadline. Credential and backend verification retain their separate deadlines, preserving `node-subscription-timeout` instead of racing it against a generic startup failure. A fresh explicit `initialize({ retryConnection: true })` requests one eligible transport retry only after authentication; ordinary attach/resume cannot clear blocked persistence, projection, checkpoint, sign-out or admission state.

- [`makeConnectedAggregateConnection.ts:360-391`](../../../packages/browser/src/AggregateNode/makeConnectedAggregateConnection.ts#L360-L391) — ends host handshake timing after executable validation and sends unverified attachment inputs with the first-attachment retry option.
- [`makeAggregateSharedWorker.ts:214-231`](../../../packages/browser/src/AggregateNode/makeAggregateSharedWorker.ts#L214-L231) — bounds identity namespace acquisition and reports `node-storage-owner-busy`.
- [`makeServiceSharedWorker.ts:233-252`](../../../packages/browser/src/ServiceNode/makeServiceSharedWorker.ts#L233-L252) — independently bounds Service namespace ownership under attachment cancellation.

See [Node view installation](./PushSequence.md#installing-a-captured-node-view) for same-row final resolution and checkpoint ownership, and [selected views](../server/SelectedViews.md) for private captured-prefix authority. Session identity and ticket capability checks do not themselves establish Chain admission, execution commit or retained `outcome`.
