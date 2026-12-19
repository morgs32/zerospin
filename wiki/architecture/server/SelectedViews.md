---
title: Selected resources, history and session delivery
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts
    sha: 22359e4f81d4fbf6485c0f0587f9854f8d657c6c
    lines: 69-165
  - path: packages/system-worker/src/AggregateAgentVersionRepo/AggregateAgentVersionRepo.ts
    sha: 136882ffec731887ead29798a7f4fa08b7510c26
    lines: 62-75
  - path: packages/system-worker/src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts
    sha: b81b4a8e7f1a43a9337b633ebccea285de72f483
    lines: 65-153
  - path: packages/system-worker/src/ServiceAgentVersionRepo/ServiceAgentVersionRepo.ts
    sha: 4bc85fb8c2e864b368487c7c976d9e357b7190de
    lines: 60-73
  - path: packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts
    sha: cedf1d8b3ddf46e252ae4cf1430ce476c0a23b8e
    lines: 115-215
  - path: packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts
    sha: 12c58429fe7297535e4953a7267a10ea29a5a741
    lines: 36-142
  - path: packages/system-worker/src/aggregateProjection/makeExposedCommandOutbox.ts
    sha: 9a45098e63c73f603635988e4e05a01147ff8993
    lines: 89-104
  - path: packages/system-worker/src/aggregateProjection/resolveAggregateProjectionView.ts
    sha: 711c6a1ff6cb4b6297fd37cf4be976bd4ae8742f
    lines: 11-62
  - path: packages/system-worker/src/serviceProjection/readServiceResources.ts
    sha: 35ca40b649b0a986ad19d80aae50c6b65087d8a5
    lines: 14-20
  - path: packages/system-worker/src/serviceAgentProjection/resolveServiceAgentView.ts
    sha: 8990bc42bb9853dfd4174dab2cb03ad125200637
    lines: 9-36
  - path: packages/system-worker/src/serviceProjection/applyServiceProjectionCommandsTx.ts
    sha: 717818f7ab4092629f8ede39256a37670b9da93e
    lines: 48-126
  - path: packages/system-worker/src/serviceProjection/applyEvaluatedCommandsTx.ts
    sha: d51f1bda7a1fddfac69db6612e7a6c5281a52b0e
    lines: 24-67
  - path: packages/system-worker/src/serviceAgentProjection/applyEvaluatedCommands.ts
    sha: 695438853850e80d9414f09e0f52dfee99806462
    lines: 15-45
  - path: packages/system-worker/src/ServiceActorVersionChain/appendExposedCommands.ts
    sha: 0bb8669df160fe36431f2137a9d3d7979173c3c6
    lines: 55-94
  - path: packages/system-worker/src/ServiceAgentVersionChain/serviceAgentVersionChainDbConfig.ts
    sha: 28b66546dc20d2939e5d3bfec5023d75f82550a0
    lines: 6-13
  - path: packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts
    sha: d7676026070fbcbeb178094b79eec5992ad84139
    lines: 120-225
  - path: packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts
    sha: bdef83f2e0b96560d8e516a41354fa197520eb8e
    lines: 40-245
  - path: packages/system-worker/src/serviceProjection/captureServiceSnapshot.ts
    sha: c4fd975dc49bb1fd2a1888a308b547363f611f13
    lines: 72-126
  - path: packages/system-worker/src/serviceAgentProjection/captureServiceAgentSnapshot.ts
    sha: e85eb27584406e24fe88833a2511ec0ee998b001
    lines: 71-105
  - path: packages/system-worker/src/aggregateSessionChain/readAggregateConnectionCapabilities.ts
    sha: 354dec68077dbf334b91b27fde33b3c94a3b4f36
    lines: 27-131
  - path: packages/system-worker/src/ServiceActorVersionChain/readServiceConnectionCapabilities.ts
    sha: 70f6d52dd6b53613f78c8a916f29382c39b54b00
    lines: 26-120
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts
    sha: 8c51ce7faaffe35e3ee199e84c1eedc9e2faeaa8
    lines: 23-63
  - path: packages/system-worker/src/ServiceActorVersionChain/onMessage/admitServiceSocketCommand.ts
    sha: 30bb18dd1c38741503284b5224e57c4a8fc14c31
    lines: 19-88
  - path: packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts
    sha: 542b06cd9ccf59691892b5417e7e70085383a3f6
    lines: 67-256
  - path: packages/system-worker/src/aggregateSessionChain/disposeConnection.ts
    sha: c3c3acd316d0ac02bf885e567ba4009d879b0691
    lines: 16-37
  - path: packages/system-worker/src/ServiceActorVersionChain/disposeConnection.ts
    sha: 740a254a396403d354e5118aadbacceae5c2a79a
    lines: 20-38
  - path: packages/system-worker/src/aggregateSessionChain/reconcileConnectionLocks.ts
    sha: a990338af20491e9658e10c129984bb8532c33fd
    lines: 17-27
  - path: packages/system-worker/src/aggregateProjection/types.ts
    sha: 755e7107c84953509635121170c905d821c2b453
    lines: 28-46
  - path: packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts
    sha: 3e5701b39c6d30025974118fd4c8d796f4080dd3
    lines: 130-148
  - path: packages/system-worker/src/aggregateSessionChain/onConnect/onConnect.ts
    sha: c51160d690ae99075fd3044342ee934ed8bf558a
    lines: 44-108
  - path: packages/system-worker/src/aggregateSessionChain/connectionState.ts
    sha: 1d504c5fc6189d7e3e82c181de61cc8ac59fe097
    lines: 10-47
  - path: packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts
    sha: c38d5e7f577119c52497f2b2a0a20b746281aafe
    lines: 1-669
  - path: packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts
    sha: 4b3db2375ea290dac022a8c1f56de3b5a4df822d
    lines: 1-688
  - path: packages/system-worker/src/AggregateActorVersionChain/aggregateActorVersionChainMigratableDORepoConfig.ts
    sha: 7ba6015c936c24c6a993eb7f31d859c07ae11bcc
    lines: 7-12
  - path: packages/system-worker/src/ServiceActorVersionChain/serviceActorVersionChainMigratableDORepoConfig.ts
    sha: d1b16e44f3344d664d2f05b7dcdf824f1ba6a51a
    lines: 5-10
  - path: packages/system-worker/src/AggregateAccessApi/openSession/openSession.ts
    sha: 7b516f311e731a2cb27afa91348632f88c04148a
    lines: 79-111
  - path: packages/owner-release-worker/src/AggregateVersionRepo/checkSessionAccess/checkSessionAccess.ts
    sha: 6939656c554d86a135dd2b7f8b62e706b8b37f17
    lines: 1-33
  - path: packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts
    sha: 6909c60fa0d8d2b4e5bb049377c6bafb02905a15
    lines: 1-625
  - path: packages/system-worker/src/AggregateChain/getSessionGrant/getSessionGrant.ts
    sha: 1b9f5a7e6d3f11d50fe560a8c54487426f7a7e1e
    lines: 1-63
  - path: packages/system-worker/src/AggregateChain/applySessionAccessTx.ts
    sha: 91b03a359916bb8ea351393ea81914f5b8cee0d2
    lines: 1-139
  - path: packages/owner-release-worker/src/AggregateVersionRepo/makeSessionAccessCheck.ts
    sha: e2f27372ecebbbd8399d9d653f548b5e5bbbb4f7
    lines: 40-86
  - path: packages/core/src/contracts/aggregateApiDependencies.ts
    sha: e0396a14ab0657f5eb0896533eeffe3eac6009fe
    lines: 34-48
  - path: packages/system-worker/src/AggregateVersionRepo/readAggregateApi.ts
    sha: 20a1b7ee83683a3123031c4eeb15549ef79dfc4b
    lines: 33-112
  - path: packages/owner-release-worker/src/makeReleaseApi.ts
    sha: fe1972921379f9e990462406cd4d90b0447e3468
    lines: 34-52
  - path: packages/system-worker/src/AggregateSessionApi/getSnapshot/getSnapshot.ts
    sha: b350bd44f288a9fb157a75397183e422000f2818
    lines: 38-90
  - path: packages/system-worker/src/AggregateChain/registerNode/registerNode.ts
    sha: 909d80deb61ef98be5c1489f91babc4712117343
    lines: 1-61
  - path: packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts
    sha: a0f93172345b072c48415af845ce6e31a8b44b12
    lines: 77-98
  - path: packages/system-worker/src/AggregateSessionApi/getBrowserCommands/getBrowserCommands.ts
    sha: a22e3d325ce7723f34adeb1c81a53b00404fc1a7
    lines: 1-97
  - path: packages/system-worker/src/aggregateSessionChain/AggregateSessionChain.ts
    sha: 11cb0d2c8772185bae083dd5cdd784890ca6b479
    lines: 1-398
---

# Selected resources, history and session delivery

AggregateActorVersionRepo, AggregateAgentVersionRepo, ServiceActorVersionRepo and ServiceAgentVersionRepo materialize selected resource views. Their matching Chains retain selected history and serve sockets. A projection acknowledgement, selected-history acknowledgement and browser replay completion prove different operations.

## Trigger

1. Actor projection activation resumes first enrollment or pending actor publication. The actor Repo records its first checkpoint and enrolls for the subsequent evaluated commands before it signals readiness. Agent activation continues to subscribe to evaluated-command history. [First actor enrollment](CanonicalHistoryHandoff.md#first-enrollment-of-an-actor-projection)

```mermaid
sequenceDiagram
  participant AggregateVersionChain
  participant AggregateActorVersionRepo
  participant exposedCommandOutbox
  participant AggregateActorVersionChain
  AggregateVersionChain->>AggregateActorVersionRepo: subscriber.receive(...)
  AggregateActorVersionRepo->>AggregateActorVersionRepo: applyEvaluatedCommands(...)
  AggregateActorVersionRepo-->>AggregateVersionChain: projection committed
  exposedCommandOutbox->>AggregateActorVersionChain: chain.appendExposedCommands(...)
  AggregateActorVersionChain-->>exposedCommandOutbox: offered positions covered
```

## Annotated workflow steps

1. Deliver complete evaluated commands from immutable release history to the exact projection identity.
   - [`AggregateVersionChain.ts:115-155`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L115-L155) — validates Actor version against the bound release and reconstructs the receiving key from Actor name/path.
2. Check fresh Actor publication capacity, then commit resources, selected output and checkpoint in one synchronous page transaction.
   - [`applyEvaluatedCommandsTx.ts:37-104`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts#L37-L104) — validates each evaluated command, replays new contiguous Actor positions and computes selected output.
   - [`applyEvaluatedCommandsTx.ts:100-141`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts#L100-L141) — inserts the selected delta and private resolution, then updates `materializationHead` within the same transaction.
3. Return after projection commitment, independently of selected-history delivery.
   - [`AggregateActorVersionRepo.ts:140-165`](../../../packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts#L140-L165) — arms recovery before committing the selected view, pending publication and materialization head.
4. Publish the complete frozen message outside SQL to its matching Chain.
   - [`makeExposedCommandOutbox.ts:89-104`](../../../packages/system-worker/src/aggregateProjection/makeExposedCommandOutbox.ts#L89-L104) — selects the exact Actor or Agent Chain and calls `appendExposedCommands` with the source key.
5. Acknowledge once the logical head covers every offered position; commit only the fresh contiguous suffix and preserve the first public/private pair at covered positions.
   - [`AggregateActorHistory.ts:589-661`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L589-L661) — validates source/order, ignores covered positions without Archive reads and atomically commits the fresh suffix with its logical head.

## Identity, selection and transaction ownership

An Aggregate Actor projection key is `{ systemId, aggregateName, aggregateId, aggregateVersion, actorName, actorVersion, userId }`. A Service Actor projection key is `{ systemId, serviceName, serviceVersion, actorName, actorVersion, userId }`. These addresses supply the SQL bindings when a projection opens or resumes. Session name, full verified claims and Node producer identify private completion and connections inside that projection.

- [`resolveAggregateProjectionView.ts:11-62`](../../../packages/system-worker/src/aggregateProjection/resolveAggregateProjectionView.ts#L11-L62) — declares both Aggregate keys and resolves exact release-selected exposure and captured selections.
- [`readServiceResources.ts:14-20`](../../../packages/system-worker/src/serviceProjection/readServiceResources.ts#L14-L20) — binds the verified userId to the Service Actor’s captured selections.

Agent view identities retain both enclosing owner version and `agentVersion`: Aggregate adds `aggregateId`; Service has no Aggregate instance. Agent selection and readable models come from that exact registered Agent release. Automation selection is separate from declaring an observable Agent.

- [`resolveAggregateProjectionView.ts:22-53`](../../../packages/system-worker/src/aggregateProjection/resolveAggregateProjectionView.ts#L22-L53) — retains `agentVersion` and resolves Agent models/selections independently of Actor claims.
- [`resolveServiceAgentView.ts:9-36`](../../../packages/system-worker/src/serviceAgentProjection/resolveServiceAgentView.ts#L9-L36) — validates the full Agent key and resolves its exact Service owner.

Each Actor projection stores authored rows plus framework row fields, a singleton checkpoint (`aggregateIndex` or `serviceIndex`, `dispositionChainHash`) and complete pending publication. Full canonical release resources support relational and `where.RAW` selection dependencies that cannot be enumerated safely. Only selected envelopes cross the snapshot/delta boundary. Actor projection validates complete evaluated commands, skips committed positions after validation, preserves sparse authored model-operation indexes and applies model mutations at the parent's `outcome.finalizedAt`. It evaluates no command program and dispatches no outgoing operation. Failure and empty selected deltas still produce one history position.

- [`applyServiceProjectionCommandsTx.ts:48-128`](../../../packages/system-worker/src/serviceProjection/applyServiceProjectionCommandsTx.ts#L48-L126) — validates contiguous Service output/hash, applies model members, computes selected changes and advances the checkpoint in its caller transaction.
- [`applyEvaluatedCommandsTx.ts:54-67`](../../../packages/system-worker/src/serviceProjection/applyEvaluatedCommandsTx.ts#L54-L67) — binds Service Actor selection and complete private publication to that transaction.
- [`applyEvaluatedCommands.ts:15`](../../../packages/system-worker/src/serviceAgentProjection/applyEvaluatedCommands.ts#L15) — replays model operations and queues selected changes with the Service Agent projection checkpoint.

AggregateAgentVersionRepo and ServiceAgentVersionRepo materialize owner history and compute the selected delta for their Agent. Agent Nodes install a selected snapshot and subscribe from its checkpoint.

Each Actor or Agent materializer permits 64 pending publications. Its synchronous projection transaction counts genuinely new positions against the current outbox before changing resources, progress or publication rows. Capacity refusal retains the previous committed state and source fanout retries; repeated materialized positions consume no new capacity. This bound covers empty deltas and failed-command publications as well.

On that specific capacity refusal, the Actor Repo may drain prior pending
publication through its captured committed head outside SQL and retry the same
offered page once. Failed delivery preserves the original capacity refusal, and a
second capacity race returns to source recovery. This lets startup catch-up span
more than one page while preserving its fixed source boundary; a successful fresh
page still acknowledges without awaiting its own publication.

- [Shared projection page recovery](../../../packages/system-worker/src/projection/receiveProjectionPage.ts) drains committed publication on capacity refusal, then retries the offered page.
- [Aggregate projection transaction](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts) and [Service projection transaction](../../../packages/system-worker/src/serviceProjection/applyServiceProjectionCommandsTx.ts) both enforce the limit before applying fresh positions.

## Immutable history and acknowledgement

Selected Actor public history has five fields: canonical admitted command `id`, command name, selected `delta`, family position and `dispositionChainHash`. Complete admitted input and canonical `outcome: { result: Success | Failure, finalizedAt }` remain in VersionChain history. Actor publication additionally carries nullable `commandResolution: { nodeId, pushIndex, sessionName, claims, failure }`; its retained child contains required Node, push index, session and full original encoded claims plus nullable public failure. Actor name/version come from the bound projection key. `applyEvaluatedCommandsTx` passes this same complete nullable resolution through pending publication, retained history and live broadcast, without rebuilding a nested Actor identity. Public insertion seals that child or its absence. A covered retry cannot add or replace it. Agent history carries the selected transition and its checkpoint. When the admitted command names the same Agent, Agent version and owner release as the projection, the selected command also carries the producing installation’s `pushIndex`. AggregateAgentNodeRepo and ServiceAgentNodeRepo use that position to retire the pending prediction in the transaction that applies the selected delta.

- [`applyEvaluatedCommandsTx.ts:106-136`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts#L106-L136) — constructs and passes one complete nullable resolution without rebuilding Actor identity.
- [`applyEvaluatedCommandsTx.ts:100-141`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts#L100-L141) — retains that resolution with selected output and checkpoint in the resource transaction.
- [`AggregateActorHistory.ts:589-661`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L589-L661) — returns complete newly committed public/private publications for post-commit live broadcast.
- [`ServiceActorHistory.ts:449-490`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L449-L490) — validates Service publication and commits only fresh positions before returning broadcasts.
- [`serviceAgentVersionChainDbConfig.ts:6-13`](../../../packages/system-worker/src/ServiceAgentVersionChain/serviceAgentVersionChainDbConfig.ts#L6-L13) — retains public Agent history and Node delivery acknowledgement only.

A selected Chain publication acknowledgement permits deletion of its projection Repo's pending delivery. Actor Archive acknowledgement separately permits relocating covered local public/private copies while preserving complete logical history. A lost acknowledgement repeats the frozen message rather than recomputing a delta from newer resources. VersionChain subscriber acknowledgement advances only the source subscriber cursor; it may lag a committed projection after a lost reply. Actor subscribers store name/path plus acknowledgement and derive Actor version from the bound release. Agent subscribers retain name/version plus acknowledgement. Catch-up/enrollment and independent retry are detailed in [Delivery and recovery](./DeliveryAndRecovery.md#fanout-catch-up-and-enrollment).

Actor publication acknowledgement proves position coverage, not equality with retry bytes. AAVR/SAVR freezes one immutable publication per contiguous position alongside resource changes; AAVC/SAVC trusts that bound producer and uses its durable logical head for covered retries. Structurally valid changed retries are ignored without insertion, broadcast or an Archive lookup. Physical Archive append still compares complete pairs exactly. Source binding, fixed-shape validation and fresh-position continuity remain required.

- [`AggregateActorHistory.ts:589-661`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L589-L661) — acknowledges covered Aggregate positions from the local head while committing only new publications.
- [`ServiceActorHistory.ts:449-490`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L449-L490) — applies the same coverage contract to the complete offered Service range.

- [`AggregateVersionChain.ts:121-145`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L121-L145) — stores Actor name/path and checks release-derived version before membership changes.
- [`AggregateVersionChain.ts:197-215`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L197-L215) — retains Agent name/version identity and available release bindings.
- [`ServiceVersionChain.ts:120-145`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L120-L145) — validates Service Actor versions before dropping the supplied version from stored subscriber identity.
- [`ServiceVersionChain.ts:172-225`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L172-L225) — refuses unavailable/mismatching Service Agent versions and retains complete name/version membership.

Actor Chains retain a durable logical head and route historical checkpoints,
public replay and private completions through their local suffix or SQL Archives.
Capturing the archived prefix and local suffix before remote reads prevents
concurrent relocation from omitting or double-counting resolutions. Private
completion remains permanently recoverable; Node progress does not authorize
deleting Archive history.

Their fixed history schemas initialize independently of current authored declarations. Retained public/private reads and Archive recovery remain available after the evaluating release is removed from the registry. Resource materialization still requires its authored release, while current connection authority is checked separately before socket disclosure.

- [`aggregateActorVersionChainMigratableDORepoConfig.ts:7-12`](../../../packages/system-worker/src/AggregateActorVersionChain/aggregateActorVersionChainMigratableDORepoConfig.ts#L7-L12) — supplies the fixed Aggregate Actor history database without an authored view resolver.
- [`serviceActorVersionChainMigratableDORepoConfig.ts:5-10`](../../../packages/system-worker/src/ServiceActorVersionChain/serviceActorVersionChainMigratableDORepoConfig.ts#L5-L10) — supplies the fixed Service Actor history database independently of the current release registry.

- [`AggregateActorHistory.ts:382-480`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L382-L480) — captures local publications before querying immutable Archive ranges and applies row/byte bounds.
- [`ServiceActorHistory.ts:440-517`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L440-L517) — captures local resolution progress before awaiting bounded Archive summaries.

## Protected Aggregate access

`AggregateAccessApi.openSession` calls `authorizeAggregateSession` with the
verified claims and session lock. For a protected Actor, AggregateVersionRepo
first catches up through a fixed finalized prefix. After `authorize`,
`readSessionGrant` asks AggregateChain for a fresh open. Only this path can
create a [grant](../../glossary.md#actor-access-grant-grantid).
If replay cannot bring the membership view up to date, `prepareSessionAccess`
returns `session-access-unavailable` before a cached decision can be reused.

- [`openSession.ts:79-111`](../../../packages/system-worker/src/AggregateAccessApi/openSession/openSession.ts#L79-L111) — binds the grant returned after authorization to the new capability.
- [`prepareSessionAccess`](../../../packages/owner-release-worker/src/AggregateVersionRepo/checkSessionAccess/checkSessionAccess.ts) — maps replay failure to unavailability before evaluating access.
- [`AggregateVersionRepo.authorizeAggregateSession`](../../../packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts) — prepares current local state for a protected authorizer.

AggregateChain captures the current `grantId` or its absence before calling
`AggregateVersionRepo.checkSessionAccess` for the Actor and verified user.
`applySessionAccessTx` compares that identity again in a synchronous
transaction. A late answer cannot remove or replace a newer grant.
An idle grant can remain until the next check.

| Check result                       | AggregateChain action                                                                   |
| ---------------------------------- | --------------------------------------------------------------------------------------- |
| Same `accessSince` in milliseconds | Keep `grantId` and `startedAt` across reconnects and releases.                          |
| `null`                             | Delete the current grant and deny the operation.                                        |
| New timestamp                      | Invalidate the previous grant. Only an authorized fresh open can issue its replacement. |
| Unavailable                        | Preserve the grant and withhold new sessions, data and command admission.               |

- [`getSessionGrant`](../../../packages/system-worker/src/AggregateChain/getSessionGrant/getSessionGrant.ts) — rejects stale capabilities and obtains the addressed release’s decision outside SQL.
- [`applySessionAccessTx`](../../../packages/system-worker/src/AggregateChain/applySessionAccessTx.ts) — reuses an uninterrupted grant or records a fresh identifier and finalized position.

Each AggregateVersionRepo activation can cache a local result, including
`null`, by Actor and user. A matching [predicate dependency](../QueriesAndTransactions.md#predicate-dependencies)
invalidates it. The next protected operation checks again. Eviction also
requires a fresh evaluation. Executing any named Aggregate API method
discards that evaluation from the cache. There is no polling or subscription
to remote membership changes.

- [`makeSessionAccessCheck.ts:40-86`](../../../packages/owner-release-worker/src/AggregateVersionRepo/makeSessionAccessCheck.ts#L40-L86) — observes committed local changes and discards in-flight decisions on remote reads or failures.

### Named Aggregate reads

In the same Instance, `organization(id)` binds the Aggregate address locally.
Yielding `mailboxAccessSince({ mailboxId, userId })` runs the read.
`InstanceRouter.getNamedAggregateApi` or the colocated `openNamedAggregateApi`
checks the bound caller release, Actor, callback and alias against the
accepted SystemSpec. Only the Aggregate ID varies. The provider's
`getReleaseApi(methods, 'finalized')` pins each method call, catches up
through the finalized position captured for that read, then executes
`method.execute(reader, args)` inside `transactionSync`. Ordinary release
API reads can lag. These checks leave pending originals to normal execution.

- [`aggregateApiDependencies.ts:34-48`](../../../packages/core/src/contracts/aggregateApiDependencies.ts#L34-L48) — suspends the read until the method Effect runs.
- [`readAggregateApi.ts:33-112`](../../../packages/system-worker/src/AggregateVersionRepo/readAggregateApi.ts#L33-L112) — rejects a substituted release and opens the named read on the declared provider.
- [`AggregateVersionRepo.getReleaseApi`](../../../packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts) — selects catch-up for the finalized read mode.
- [`makeReleaseApi.ts:34-52`](../../../packages/owner-release-worker/src/makeReleaseApi.ts#L34-L52) — runs catch-up before the provider’s synchronous read transaction.

Each decision is a point-in-time check for one operation. That operation
may finish after membership changes. No local write transaction spans a
remote call and no cross-Aggregate lock protects the interval. The next
check can observe the change even when the caller's `aggregateIndex` has
stayed fixed.

## Captured snapshots and private progress

AggregateAgentVersionRepo and ServiceAgentVersionRepo provide the backend Node with selected resources, its owner index and the matching verified dispositionChainHash through `getNodeSnapshot()`. The Actor snapshot includes the authenticated Actor identity and claims.

Snapshot procedures read current committed projection state; they do not force VersionRepo execution or source-tip replay. Aggregate snapshots use `readSelectedResourcesAndCheckpoint` to read selected resources and checkpoint N synchronously. Service snapshots use a synchronous read transaction. Pending publication drains through N after the local read, then the Chain verifies exactly N’s retained hash. A newer publication cannot relabel captured resources. For Actors the imported position is the first valid checkpoint, including zero when the source was at genesis. Actor capture additionally reads its entitled private prefix bounded by N; Agent capture returns public resources/checkpoint only.

- [`getSnapshot.ts:83-162`](../../../packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts#L83-L162) — captures Aggregate resources, publishes through the captured position, checks its hash and reads the Actor prefix only through that position.
- [`getSnapshot.ts:193-243`](../../../packages/system-worker/src/aggregateProjection/getSnapshot/getSnapshot.ts#L193-L243) — Agent capture returns the public snapshot without a private-prefix read.
- [`captureServiceSnapshot.ts:72-126`](../../../packages/system-worker/src/serviceProjection/captureServiceSnapshot.ts#L72-L126) — captures Service resources under the admitted model selection, verifies exact publication and requests the bounded private prefix.
- [`captureServiceAgentSnapshot.ts:71-105`](../../../packages/system-worker/src/serviceAgentProjection/captureServiceAgentSnapshot.ts#L71-L105) — captures and verifies the Service Agent public snapshot with no private completion.

For a protected Actor, `AggregateChain` copies `commandProgress.finalizedThroughIndex`
to `startedAt` on grant creation. This server-only floor can be identical for
two grants. After projection publication, `AggregateSessionApi.getSnapshot`
checks current access and refuses a checkpoint below the floor with
`session-grant-snapshot-required`. A non-null `nodeId` and matching
`expectedGrantId` let that snapshot establish the protected producer.
Omitting `expectedGrantId` with a Node ID requires an existing binding.
A null Node ID captures no producer authority.

- [`getSnapshot.ts:38-90`](../../../packages/system-worker/src/AggregateSessionApi/getSnapshot/getSnapshot.ts#L38-L90) — checks the expected grant and uses the published snapshot index for registration or disclosure.
- [`AggregateChain.registerNode`](../../../packages/system-worker/src/AggregateChain/registerNode/registerNode.ts) — checks current access and the floor before writing or verifying the producer.

Aggregate private progress first requires the requested Actor name/version to match the bound projection key, then compares every bounded Node resolution with the exact session and full actual claims and requires consecutive pushes from one. An Agent projection cannot request private Node recovery. Service's scalar reader checks the bound Actor name/version, nonnegative safe cursors and full structural claims/session equality across **all** bounded Node rows, including those before the requested offset. Positive validated pushes satisfy `COUNT(*) = COUNT(DISTINCT pushIndex) = MAX(pushIndex)`. Null Node permits only offset zero; an unknown Node resolves through zero at offset zero; an offset beyond the proved prefix fails. Public payload decoding and selected-model filtering belong to actual replay readers, not this scalar proof.

- [`AggregateActorHistory.ts:481-546`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L481-L546) — validates the bound Actor and all local/archived resolution fragments through the captured Aggregate bound.
- [`ServiceActorHistory.ts:440-517`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L440-L517) — validates all bounded Service resolution fragments, historical ownership and contiguous private progress.

## Connections, replay and disposal

AggregateActorVersionChain and ServiceActorVersionChain retain each connection's selected models and contracts. On every message they validate the Actor identity, user and claims before executing the requested socket operation. SystemRepo spends the ticket and forwards the verified headers to the addressed Actor Chain. [Socket forwarding](../../../packages/system-worker/src/SystemRepo/handleFetch/forwardSessionSocket.ts)

Protected ticket issuance and redemption each check the grant. Socket
resume and `getBrowserCommands` require the existing Node binding and a
cursor at or above the grant floor. Resume uses `create: false`.
`replayAggregateSocketCommands` checks again after reading each page and
before going live. `AggregateSessionChain` checks each grant once per live
batch. An outage closes the connection for retry. Revocation prevents
delivery of **all** outstanding data for that grant, including older backlog.
Retained selected history remains available to other entitled consumers.

- [`handleFetch.ts:77-98`](../../../packages/system-worker/src/SystemRepo/handleFetch/handleFetch.ts#L77-L98) — refuses the spent ticket before forwarding on denial or unavailability.
- [`AggregateSessionApi.getBrowserCommands`](../../../packages/system-worker/src/AggregateSessionApi/getBrowserCommands/getBrowserCommands.ts) — requires the protected producer and checks its requested index before returning a page.
- [`replayAggregateSocketCommands.ts:67-94`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts#L67-L94) — verifies the resume binding without creating it.
- [`replayAggregateSocketCommands.ts:111-149`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts#L111-L149) — checks the socket and attachment after the checkpoint lookup. Missing retained capabilities trigger `state-required` only during resume validation.
- [`replayAggregateSocketCommands.ts:203-227`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts#L203-L227) — rechecks access after page reads and before replay completion.
- [`AggregateSessionChain`](../../../packages/system-worker/src/aggregateSessionChain/AggregateSessionChain.ts) — checks grants after retaining the batch and closes revoked and unavailable connections with distinct reasons.

Actor ingress validates the ID-less input, claims, session, Node/push tuple and selected ordinary contract version before AggregateChain or ServiceChain assigns the canonical ID on first admission. Public and private replay use independent cursors on retained history. Replay fetches immutable bounded pages asynchronously and revalidates retained authority after awaits. The final logical-head check, checkpoint/private completion and transition to live share one synchronous turn. Live delivery exposes private failure only to the exact entitled Actor/Node/session/full claims; another recipient receives null. A canonical matching command ID settles optimism even when the selected delta is empty or failure is null. The receiving Node workflow is [SessionWebSocket](../browser/SessionWebSocket.md).

- [`admitAggregateSessionCommand.ts:23-63`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/admitAggregateSessionCommand.ts#L23-L63) — checks Actor identity and contract version, forwards the session grant when present and requires exactly one acknowledgement.
- [`admitServiceSocketCommand.ts:19-88`](../../../packages/system-worker/src/ServiceActorVersionChain/onMessage/admitServiceSocketCommand.ts#L19-L88) — validates Service owner, selected contract, full claims and producer before unchanged admission.
- [`replayAggregateSocketCommands.ts:227-256`](../../../packages/system-worker/src/aggregateSessionChain/onMessage/replayAggregateSocketCommands.ts#L227-L256) — checks retained authority and current logical head before replay-complete and live installation, without an intervening Archive await.

Socket failure follows retained-history commitment and cannot undo it. Service disposal sends a notice and requests closure only while the socket is open. If broadcast and message handling both dispose the same connection, each still attempts to clear the attachment and delete its capability row. Activation completes socket enumeration before deleting only absent Actor rows in a transaction. Enumeration failure deletes nothing, and surviving hibernated or replaying sockets keep capabilities. Cleanup never removes history.

- [`disposeConnection.ts:16-37`](../../../packages/system-worker/src/aggregateSessionChain/disposeConnection.ts#L16-L37) — fences Actor attachments and attempts Actor SQL capability deletion even if close fails.
- [`disposeConnection.ts:20-38`](../../../packages/system-worker/src/ServiceActorVersionChain/disposeConnection.ts#L20-L38) — rechecks socket state before each transport operation and attempts SQL cleanup even if it throws.
- [`reconcileConnectionLocks.ts:17-27`](../../../packages/system-worker/src/aggregateSessionChain/reconcileConnectionLocks.ts#L17-L27) — collects surviving socket IDs before pruning absent rows.

## Historical evidence

The final pre-deletion [projection clarification](https://github.com/morgs32/zerospin/blob/7b44d48e68e3637bc075ca5d249305d5e64d2aaa/packages/system-worker/src/aggregateProjection/README.md) and [connection clarification](https://github.com/morgs32/zerospin/blob/7b44d48e68e3637bc075ca5d249305d5e64d2aaa/packages/system-worker/src/aggregateSessionChain/README.md) from Plan 272 are incorporated above: bound Actor identity, full actual claims and one complete nullable command resolution remain distinct responsibilities.

The dated reports in [Plans 211/212](../../archive/plans/211-plan-agent-exposed-command-history.md), [214](../../archive/plans/214-plan-service-ordered-operations-and-finalized-at.md), [216](../../archive/plans/216-plan-service-actor-subscriber-identity.md), [217](../../archive/plans/217-plan-service-direct-resolution-prefix-read.md) and [218](../../archive/plans/218-plan-service-connection-capabilities-and-disposal.md) retain their original scopes. The [pre-consolidation Service projection report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/serviceProjection/README.md) preserves detailed fixture/results/limitations; the [Agent history report](https://github.com/morgs32/zerospin/blob/79c1824b1a0353f770211851c0bfe1cc54d0ba46/packages/system-worker/src/aggregateSessionChain/README.md#replay-disposal-and-recovery) preserves the 2026-10-23 observer evidence. Trusted headers, disposable SQLite and explicit activation controls do not establish browser startup, authentication providers or deployed scheduling. This documentation migration establishes no fresh runtime acceptance and changes no fixed schema or storage.
