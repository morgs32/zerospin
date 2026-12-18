---
title: Version Chain Archives
updated: 2026-12-18
sources:
  - path: packages/system-worker/src/makeDORepo/makeRepoAlarms.ts
    sha: 02831150289322ac0a7b654e44b9ceaa6251ffba
    lines: 32-108
  - path: packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts
    sha: 6e022fca970cadd0e01aef5113b0c3ba159c6cdb
    lines: 1-570
  - path: packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts
    sha: 1ffffca33bf63d60c8dce96c23d3ee42c2901dd9
    lines: 1-513
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts
    sha: bbd44d38eccfd339a014f46b01c729e58e6a425f
    lines: 1-549
  - path: packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts
    sha: cedf1d8b3ddf46e252ae4cf1430ce476c0a23b8e
    lines: 1-659
  - path: packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts
    sha: d7676026070fbcbeb178094b79eec5992ad84139
    lines: 1-835
  - path: packages/system-worker/src/AggregateVersionArchive/AggregateVersionArchive.ts
    sha: 6ccc84ce98c82cd02d8f8b480b60baae3ac77f38
    lines: 1-203
  - path: packages/system-worker/src/ServiceVersionArchive/ServiceVersionArchive.ts
    sha: b086c247ec0b2984446f134cb5b31bdc3794d6c5
    lines: 1-234
  - path: packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts
    sha: d59f5fbb2c05ce48ffd425d6d7c9bc4bea97fc2b
    lines: 1-177
  - path: packages/system-worker/src/AggregateVersionArchive/aggregateVersionArchiveName.ts
    sha: 05d46f6dedd8e90e7a757ffd557d343855eafd63
    lines: 1-24
  - path: packages/system-worker/src/ServiceVersionArchive/serviceVersionArchiveName.ts
    sha: 9ea33ea543a62f044482d997c13e7fce563e8dab
    lines: 1-22
  - path: packages/system-worker/src/makeDORepo/makeDORepo.ts
    sha: e5f49275612b4ccc3da33149cfe39dd0ccf53c24
    lines: 102-396
  - path: packages/system-worker/src/AggregateVersionChain/aggregateVersionChainDbConfig.ts
    sha: 8ef900c152486b5629f25a36d993441275fac26d
    lines: 1-64
  - path: packages/system-worker/src/ServiceVersionChain/serviceVersionChainDbConfig.ts
    sha: 9c62ed7b204bd84278b19cb0c52c4a7f0c8b661b
    lines: 1-75
  - path: packages/system-worker/src/ServiceVersionChain/appendEvaluatedCommandsTx.ts
    sha: 51c44d41019b6859ace58a0efa6c8466a0fa61fb
    lines: 1-182
  - path: packages/system-worker/src/AggregateVersionChain/aggregateHistoryStorage.ts
    sha: dece2ac70ec7d659aefe863b0812128446a846c9
    lines: 1-98
  - path: packages/system-worker/src/ServiceVersionChain/readServiceCommandPage.ts
    sha: 0fb590060134047ea008611c6c24d24fcbb1043a
    lines: 1-63
  - path: packages/system-worker/src/makeRecoveryRegistry/makeRecoveryRegistry.ts
    sha: 398f8f3e1a22340da7537f06c303a9324e2ada4f
    lines: 1-77
  - path: packages/system-worker/src/AggregateActorVersionArchive/AggregateActorVersionArchive.ts
    sha: 5ab436ebad889a5d130e555c40a77480b0cc79de
    lines: 1-255
  - path: packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts
    sha: c38d5e7f577119c52497f2b2a0a20b746281aafe
    lines: 1-669
  - path: packages/system-worker/src/ServiceActorVersionArchive/ServiceActorVersionArchive.ts
    sha: c6b799265f4ed18a5b065d76e83fa0ae386e472d
    lines: 1-321
  - path: packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts
    sha: 4b3db2375ea290dac022a8c1f56de3b5a4df822d
    lines: 1-688
  - path: packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts
    sha: e316a1bccd39466b96026ed0605cb2ba214f45a4
    lines: 38-78
  - path: packages/system-worker/src/serviceProjection/applyEvaluatedCommandsTx.ts
    sha: d51f1bda7a1fddfac69db6612e7a6c5281a52b0e
    lines: 27-64
  - path: packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts
    sha: 22359e4f81d4fbf6485c0f0587f9854f8d657c6c
    lines: 69-138
  - path: packages/system-worker/src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts
    sha: b81b4a8e7f1a43a9337b633ebccea285de72f483
    lines: 65-138
  - path: packages/system-worker/src/AggregateActorVersionChain/aggregateActorHistoryStorage.ts
    sha: 3904824760205f7cca0fc940a03875fb4041cb28
    lines: 86-140
  - path: packages/system-worker/src/AggregateActorVersionChain/aggregateActorVersionChainMigratableDORepoConfig.ts
    sha: 7ba6015c936c24c6a993eb7f31d859c07ae11bcc
    lines: 7-12
  - path: packages/system-worker/src/ServiceActorVersionChain/serviceActorVersionChainMigratableDORepoConfig.ts
    sha: d1b16e44f3344d664d2f05b7dcdf824f1ba6a51a
    lines: 5-10
---

AggregateVersionArchive and ServiceVersionArchive retain complete evaluated
commands with their admitted input, original `payloadFailure` when a continuation mapper failed, original release, `outcome`, operations,
`dispositionChainHash` and global position. AggregateVersionChain routes reads and
writes through its Archive directory and owns the published head.
ServiceVersionChain publishes a local suffix and archives it independently.
After compaction, `AggregateChain.admitExternalContinuation` and
`ServiceChain.admitExternalContinuation` search published commands after the supplied
parent index. An identical command and mapper failure recover the original Chain
index. A content conflict reports the original release, command ID and index.

[Canonical History Handoff](./CanonicalHistoryHandoff.md) governs when an
admission Chain can adopt a published prefix.

## Aggregate publication

```mermaid
sequenceDiagram
  autonumber
  participant AVR as AggregateVersionRepo
  participant AVC as AggregateVersionChain
  participant AVA as AggregateVersionArchive
  AVR->>AVC: appendEvaluatedCommands with the pending page
  Note over AVC: Hold the append permit and validate the complete page
  AVC->>AVA: Append or verify exact repeats in the assigned range
  AVA-->>AVC: Durable append result
  Note over AVC: On definite capacity refusal, persist the successor route and continue
  Note over AVC: After the entire page is durable, arm recovery and commit the published head
  AVC-->>AVR: Publication acknowledgement
  Note over AVR: Delete the acknowledged pending page
```

## Annotated workflow steps

1. AggregateVersionRepo delivers its complete pending publication to the same-key AggregateVersionChain.
   - [`AggregateVersionRepo.ts:263-277`](../../../packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts#L263-L277) — sends the pending evaluated commands and awaits the append envelope.
2. AggregateVersionChain awaits an append result from each assigned AggregateVersionArchive range.
   - [`AggregateVersionChain.ts:402-420`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L402-L420) — routes the portion and captures a transport failure.
3. AggregateVersionArchive commits its contiguous suffix or verifies exact repeats.
   - [`AggregateVersionArchive.ts:59-111`](../../../packages/system-worker/src/AggregateVersionArchive/AggregateVersionArchive.ts#L59-L111) — validates the Archive identity and appends complete evaluated commands.
4. AggregateVersionChain arms Actor and Agent recovery before committing the published head and acknowledging the page. AggregateVersionRepo can then delete the pending page.
   - [`AggregateVersionChain.ts:548-588`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L548-L588) — validates the contiguous fresh suffix, awaits all Archive writes and advances the head once.

If one range commits and a later write fails, AggregateVersionRepo retains the
whole page and AggregateVersionChain exposes the previous published head.
Retries verify already durable rows and resume through the recorded routes.
Point reads and fanout pages are capped at the published head.

- [`AggregateVersionChain.ts:353-400`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L353-L400) — caps point and page reads before invoking an Archive.
- [`AggregateVersionChain.ts:421-465`](../../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts#L421-L465) — validates a capacity response, records a successor and leaves other failures to publication recovery.

## Service publication

ServiceVersionChain creates its Archive cursor at zero. When it adopts a branch
checkpoint, it sets the cursor to the inherited position and starts the first
local Archive at the next command. AggregateActorVersionChain and
ServiceActorVersionChain seed their Archive cursors from their initial Actor
checkpoints. From those starting positions, only a successful reply for a
complete Archive delivery advances the cursor and prunes covered local rows.
Projection subscribers enroll separately and advance their own cursors.

## Trigger

1. ServiceVersionRepo delivers its complete pending publication to ServiceVersionChain.
   - [`ServiceVersionRepo.ts:221-232`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L221-L232) — sends complete pending evaluated commands to the same-key VersionChain.
2. ServiceVersionChain arms its alarm before committing the local suffix. A cold read can return immediately from retained history.
   - [ServiceVersionChain.onRepoStartup](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L352-L379) — initializes the head and persistent Archive cursor without starting delivery.
   - [ServiceVersionChain.appendEvaluatedCommands](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L711-L729) — finishes retry validation before protecting the append transaction.

```mermaid
sequenceDiagram
  autonumber
  participant ServiceVersionRepo
  participant ServiceVersionChain
  participant archiveFanout
  participant receiver
  participant archive as archive: ServiceVersionArchive
  ServiceVersionRepo->>ServiceVersionChain: chain.appendEvaluatedCommands(...)
  Note over ServiceVersionChain: Arm recovery, then commit complete commands and logical head
  par Publication reply
    ServiceVersionChain-->>ServiceVersionRepo: local publication acknowledgement
  and Independent archival from the Repo alarm
    Note over archiveFanout,receiver: openReceiver() returns the ServiceVersionChain delivery callback
    archiveFanout->>receiver: receiver.receive(...)
    receiver->>ServiceVersionChain: #deliverArchivePage(...)
    ServiceVersionChain->>archive: archive.appendEvaluatedCommands(...)
    archive-->>ServiceVersionChain: durable Archive acknowledgement
    ServiceVersionChain-->>receiver: complete-page result
    receiver-->>archiveFanout: delivery acknowledgement envelope
    archiveFanout->>archiveFanout: storage.acknowledge(...)
    Note over archiveFanout,ServiceVersionChain: One transaction advances the Archive cursor and prunes covered local copies
  end
```

## Annotated workflow steps

1. ServiceVersionRepo publishes complete committed output to ServiceVersionChain.
   - [`ServiceVersionRepo.ts:221-232`](../../../packages/owner-release-worker/src/ServiceVersionRepo/ServiceVersionRepo.ts#L221-L232) — sends complete pending evaluated commands to the same-key VersionChain.
2. ServiceVersionChain returns after the local commit. Its alarm starts Archive delivery independently of the publication reply.
   - [ServiceVersionChain.appendEvaluatedCommands](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L711-L729) — commits the validated suffix under the shared scheduling permit.
   - [RepoAlarms.run](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts#L91-L108) — protects the next pass before starting eligible deliveries.
3. Archive fanout obtains the returned subscriber receiver and invokes its receive method with the bounded page.
   - [`makeFanoutQueue.ts:228-250`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L228-L250) — obtains the subscriber receiver, calls receiver.receive and disposes it afterward.
4. The returned receiver's callback enters ServiceVersionChain's source-owned delivery procedure.
   - [`ServiceVersionChain.ts:336-345`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L336-L345) — returns an inline receive callback that runs #deliverArchivePage through the configured runtime and RPC envelope wrapper.
5. ServiceVersionChain routes each portion to its assigned physical Archive without changing command positions or output.
   - [`ServiceVersionChain.ts:420-439`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L420-L439) — resolves the current range and invokes its Archive append method.
6. The Archive atomically appends its contiguous new suffix or compares exact complete output at existing positions before acknowledging.
   - [`ServiceVersionArchive.ts:90-152`](../../../packages/system-worker/src/ServiceVersionArchive/ServiceVersionArchive.ts#L90-L152) — commits a contiguous physical suffix or verifies exact retained output.
7. The delivery procedure finishes only after every portion has been retained. Partial delivery and lost replies leave source acknowledgement unchanged.
   - [`ServiceVersionChain.ts:472-479`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L472-L479) — propagates failed portions and returns only after every offered row was acknowledged.
8. The returned receiver resolves its delivery acknowledgement envelope to the fanout queue.
   - [`ServiceVersionChain.ts:336-345`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L336-L345) — returns the configured runtime Promise after wrapping the delivery procedure's outcome in the worker RPC envelope.
9. Fanout acknowledgement advances the source's single Archive cursor and deletes covered local copies in the same synchronous transaction. Logical history remains retained in Archives.
   - [`makeFanoutQueueStorage.ts:135-144`](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts#L135-L144) — updates the monotonic cursor and invokes the source callback in one transaction.
   - [`ServiceVersionChain.ts:301-335`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L301-L335) — configures the singleton Archive subscriber and deletes only its acknowledged local prefix.

## Physical ranges and rollover

Each physical Archive key contains its complete source identity, evaluating
release and first domain position. The command's own `aggregateVersion` or
`serviceVersion` remains its original admission release. The next directory start
bounds the preceding range; the greatest start identifies the newest Archive.

- [`aggregateVersionArchiveName.ts:1-24`](../../../packages/system-worker/src/AggregateVersionArchive/aggregateVersionArchiveName.ts#L1-L24) — binds the Archive name to the source identity, evaluating release and first domain position.
- [`serviceVersionArchiveName.ts:1-22`](../../../packages/system-worker/src/ServiceVersionArchive/serviceVersionArchiveName.ts#L1-L22) — binds the Archive name to the source identity, evaluating release and first domain position.
- [`ServiceVersionChain.ts:391-418`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L391-L418) — derives the physical range bounds from ordered directory starts.

Only a definite native `SQLITE_FULL`, including a Drizzle-wrapped cause, opens a
successor. The source records its start immediately after the old Archive's durable
head in a synchronous transaction, then routes the unacknowledged page across both
ranges. After a lost acknowledgement, the old Archive may be ahead of the source
cursor; its existing rows are compared again before delivery reaches the successor.
Other failures retry the existing Archive. An empty Archive that cannot accept its
first batch returns failure rather than repeatedly allocating a successor.

- [`ServiceVersionArchive.ts:34-41`](../../../packages/system-worker/src/ServiceVersionArchive/ServiceVersionArchive.ts#L34-L41) — recognizes native storage-full causes through error wrappers.
- [`ServiceVersionChain.ts:443-475`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L443-L475) — records the successor at the reported durable head plus one and continues range-aware delivery.

Obtaining the new named Repo reference does not initialize it. The first append
activates it through the standard constructor gate. The source needs no explicit
creation RPC or `blockConcurrencyWhile` for its synchronous directory update;
receiving Repo initialization still uses the ordinary constructor gate.

- [`makeDORepo.ts:217-264`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L217-L264) — returns the named namespace reference without a readiness call.
- [`makeDORepo.ts:292-396`](../../../packages/system-worker/src/makeDORepo/makeDORepo.ts#L292-L396) — gates registration, schema initialization and activation in the receiving Repo.

## Service backlog and retained reads

The ServiceVersionChain logical head supplies the fanout tip after local pruning. One logical
Archive subscriber cursor records the archived prefix; rollover changes physical
routing, never subscriber membership.

- [`serviceVersionChainDbConfig.ts:1-63`](../../../packages/system-worker/src/ServiceVersionChain/serviceVersionChainDbConfig.ts#L1-L63) — separates the logical head, Archive directory and Archive acknowledgement from projection progress.

The initial source limit is 64 unarchived new commands, matching the publisher's
page size. Oversized new batches fail explicitly. A temporarily full backlog
rejects before mutation, leaving the VersionRepo publication pending. Exact retries
remain valid at the cap and compare the complete command at its known domain
position through local or archived history. ServiceVersionChain trusts the committed publication from its bound ServiceVersionRepo.

- [`appendEvaluatedCommandsTx.ts:62-72`](../../../packages/system-worker/src/ServiceVersionChain/appendEvaluatedCommandsTx.ts#L62-L72) — counts new positions against the durable head and Archive cursor before inserts.
- [`ServiceVersionChain.ts:687-729`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L687-L729) — compares complete old-position publications before inserting their genuinely new suffix.

Archive delivery and read pages contain at most 64 rows and use a 1 MiB encoded
budget, allowing one larger valid command so a page can progress. Readers load rows
incrementally. Slow and newly enrolled Actor/Agent subscribers read the same
logical history after local pruning. Their acknowledgements advance their own
cursors, without deleting retained history. Point reads and checkpoints preserve
complete output; unavailable or missing retained ranges fail instead of appearing
empty. Metadata-only requests read the source head without an Archive RPC.

- [`readServiceCommandPage.ts:28-63`](../../../packages/system-worker/src/ServiceVersionChain/readServiceCommandPage.ts#L28-L63) — builds byte- and row-bounded pages incrementally.
- [`ServiceVersionChain.ts:598-664`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L598-L664) — routes archived-prefix pages to the selected physical range and preserves the logical source tip.

- [`ServiceVersionChain.ts:795-835`](../../../packages/system-worker/src/ServiceVersionChain/ServiceVersionChain.ts#L795-L835) — recovers historical checkpoints from the same archive-backed evaluated-command reader.

ServiceVersionChain and ServiceVersionArchive decode complete SQL rows through the owning Repo's `dbConfig.tables.commands` codec.

- [`readServiceCommandPage.ts:17-25`](../../../packages/system-worker/src/ServiceVersionChain/readServiceCommandPage.ts#L17-L25) — decodes through the caller-provided Service history table before domain validation.

## Recovery after activation

ServiceVersionChain, AggregateActorVersionChain and ServiceActorVersionChain
register Archive delivery without starting a send on activation. An alarm
survives eviction between commit and delivery. The alarm compares the local
head with the Archive cursor and starts a drain independently of projection
delivery. A lost reply leaves the cursor and local suffix intact. A retry
verifies the identical page before one acknowledgement transaction advances
the cursor and prunes its covered rows. An Actor Chain prunes public and private
rows together. Lagging projections read from the same logical history after
pruning. Only the Repo alarm may retire recovery after checking every queue.

- [Archive delivery](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts#L210-L242) — acknowledges only the last row actually delivered after the complete reply.
- [Fanout storage](../../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueueStorage.ts#L126-L147) — commits the subscriber cursor and source-specific pruning atomically.
- [Shared alarm](../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts#L32-L65) — preserves outstanding delivery and earlier Agent deadlines.

## Actor exposed-command Archives

AggregateActorVersionChain and ServiceActorVersionChain use the same local
publication commit and independent archival workflow. Their physical Archives are
AggregateActorVersionArchive and ServiceActorVersionArchive, keyed by the complete
Actor projection identity plus its first domain index. They retain the five public
exposed-command fields and the exact optional private resolution. The public
parent and resolution child commit together; physical Archive retries compare
both or the child's absence. Connection locks and sockets remain in the Actor
Chain.

- [`AggregateActorVersionArchive.ts:71-126`](../../../packages/system-worker/src/AggregateActorVersionArchive/AggregateActorVersionArchive.ts#L71-L126) — parses complete append RPC props, verifies the bound source and atomically appends Aggregate public/private publications with exact retry comparison.
- [`ServiceActorVersionArchive.ts:86-189`](../../../packages/system-worker/src/ServiceActorVersionArchive/ServiceActorVersionArchive.ts#L86-L189) — validates and atomically appends complete Service public/private publications, comparing exact retries.

AAVC/SAVC publication acknowledgement proves that the complete offered range is
covered by its durable logical head. Each bound AAVR/SAVR producer freezes its
publication with resource changes. Covered positions are ignored after structural
validation even if the retry bytes differ, without reading an old Archive or
broadcasting again. Only the fresh contiguous suffix is inserted. This permits
settling a lost publication reply after relocation even when that old Archive is
unavailable; replay and private recovery retain their Archive dependencies.

- [`AggregateActorHistory.ts:589-661`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L589-L661) — validates the bound producer and ordered publication, then commits fresh positions against the current logical head.
- [`ServiceActorHistory.ts:449-490`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L449-L490) — acknowledges covered Service positions and returns broadcasts only for newly committed publications.

Each Actor Repo's pending publication outbox is bounded at 64 positions separately
from its Actor Chain's 64-position unarchived suffix. Projection transactions
refuse insufficient fresh capacity before changing resources, progress or pending
output; repeats consume no new capacity. Activation first drains already-committed
pending publication through its captured materialization head, then catches up
and enrolls. Source fanout acknowledgement still proves materialization plus
complete pending publication rather than physical archival.

- [`applyEvaluatedCommandsTx.ts:38-78`](../../../packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts#L38-L78) — bounds new Aggregate Actor pending output in the resource transaction.
- [`applyEvaluatedCommandsTx.ts:27-64`](../../../packages/system-worker/src/serviceProjection/applyEvaluatedCommandsTx.ts#L27-L64) — bounds new Service Actor pending output before model application.
- [`AggregateActorVersionRepo.ts:126-138`](../../../packages/system-worker/src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts#L126-L138) — drains the captured pending Aggregate publication before activation catch-up.
- [`ServiceActorVersionRepo.ts:126-138`](../../../packages/system-worker/src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts#L126-L138) — drains the captured pending Service publication before subscription.

Archive acknowledgement deletes only covered local child/parent copies. Complete
public and private history stays permanently recoverable, independently of Node
acknowledgements. Actor archival changes neither the browser protocol nor initial
snapshot installation. Agent history remains outside this milestone.

- [`AggregateActorHistory.ts:193-204`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L193-L204) — deletes covered local Aggregate resolution children and public parents inside fanout acknowledgement.
- [`ServiceActorHistory.ts:159-169`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L159-L169) — deletes covered local Service resolution children and public parents inside fanout acknowledgement.

Private prefix readers snapshot the archived prefix and local suffix before
awaiting Archive summaries. Each nonempty fragment proves a contiguous push
interval and exact historical session/full-claims ownership; adjacent fragments
must join from push 1. Scalar summaries do not decode public deltas. Reads visit
Archive ranges sequentially, so latency grows with the number of relevant ranges.
Failure of any required Archive fails the read.

Covered public positions cannot disappear as an empty successful tail. Aggregate
local capture reports a typed missing-history failure, while scans for private
completions may legitimately find no matching rows when no public positions
remain unread.

- [`aggregateActorHistoryStorage.ts:86-140`](../../../packages/system-worker/src/AggregateActorVersionChain/aggregateActorHistoryStorage.ts#L86-L140) — distinguishes a missing covered public tail from an empty filtered private range.

- [`AggregateActorHistory.ts:521-587`](../../../packages/system-worker/src/AggregateActorVersionChain/AggregateActorHistory.ts#L521-L587) — combines captured local and archived resolution summaries while validating identity and contiguous push intervals.
- [`ServiceActorHistory.ts:492-573`](../../../packages/system-worker/src/ServiceActorVersionChain/ServiceActorHistory.ts#L492-L573) — validates all bounded historical owner fragments and rejects gaps or impossible private offsets.

Actor Chain history/schema activation and Archive recovery require no current
authored release declaration. Retained history remains readable after release
deregistration. New connection admission and retained-socket capability validation
still require current authored authority; resource materialization and pending
authored execution retain their separate exact-code requirements.

- [`aggregateActorVersionChainMigratableDORepoConfig.ts:7-12`](../../../packages/system-worker/src/AggregateActorVersionChain/aggregateActorVersionChainMigratableDORepoConfig.ts#L7-L12) — initializes the fixed Aggregate Actor history schema directly.
- [`serviceActorVersionChainMigratableDORepoConfig.ts:5-10`](../../../packages/system-worker/src/ServiceActorVersionChain/serviceActorVersionChainMigratableDORepoConfig.ts#L5-L10) — initializes the fixed Service Actor history schema without resolving the Actor declaration.
