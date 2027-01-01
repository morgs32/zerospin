---
title: Command lifecycle
description: Follow a connected command from its producer checkpoint through original execution, outcome retention and delivery.
order: 13
---

## What an admission reply proves

Suppose a player submits a move from a [connected session](/handbook/sessions-and-synchronization). Two players can read the same board and both stage a move. The game’s `AggregateChain` assigns each admitted command a position. The addressed release checks the board in that order. Both players can receive `Admitted` even if the second move fails a guard.

One `AggregateChain` orders commands across releases of **one instance**. One `ServiceChain` orders commands across releases of **one Service**. Each release owns its own resources and evaluations. A command from a Node follows these steps.

| Boundary                 | Aggregate                                               | Service                                               | Durable evidence                                                         |
| ------------------------ | ------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------ |
| Node admission           | `AggregateChain.admitFromAggregateNode`                 | `ServiceChain.admitFromServiceNode`                   | Admitted input, canonical `id`, owner position and producer checkpoint   |
| Original delivery        | `finalizeCommandOutbox`                                 | `executeCommandOutbox`                                | The oldest admitted command with a null `outcome` remains pending        |
| Execution commit         | `AggregateVersionRepo.finalizeCommandSubscriber`        | `ServiceVersionRepo.executeCommandSubscriber`         | Release resources, materialization head and complete pending publication |
| Original acknowledgement | `AggregateChain` calls `recordOriginalCommandOutcomeTx` | `ServiceChain` calls `recordOriginalCommandOutcomeTx` | Original `outcome`, finalized position and pending outgoing operations   |
| Publication              | `AggregateVersionChain`                                 | `ServiceVersionChain`                                 | Immutable evaluated history for this release                             |

Publication and original acknowledgement can happen in either order after the execution commit. The VersionRepo clears its publication outbox only after the VersionChain has stored the entire page in its Archive and committed the published head. An Actor projection and the originating Node can each be further behind. To see what reached the player, follow [selected views](/handbook/selected-views).

## Admit a page once

1. The Chain checks the Node’s owner release, Session, Actor version and stable identity against its producer binding. `AggregateChain` and `ServiceChain` check current Actor access before fresh admission. The Node must keep the same input bound to each `pushIndex` across retries.
2. Fresh positions require a valid release and contract grant. A synchronous transaction rechecks progress after remote validation. A gap or a later invalid entry prevents the page from partially advancing producers.
3. For the next consecutive push, `appendAggregateCommand` or `appendServiceCommand` assigns an `aggregateIndex` or `serviceIndex` and a canonical `cmd_<authoredName>_<uuidv7>` ID. The append, last UUID, producer position and latest ID commit together. The UUID increases within that Chain even if the clock moves backwards. Different Chains generate IDs independently. It exposes approximate time but omits the instance ID and Chain position.

A fresh push and a retry of the latest push return `{ _tag: 'Admitted', id }`. An older covered push returns `{ _tag: 'AlreadyAdmitted' }`. Only the latest ID survives in that Node’s checkpoint. Both Chains compare the command name, contract version and encoded payload with the admitted command. A conflict rejects the page. A renewal can change claims and expiry. A retry preserves the facts recorded at admission. After compaction the Chain reads published history to recover the original input for that Node and push position. A full backlog delays fresh admission while covered pushes remain recoverable. A rejected attempt creates no admitted command or durable admission audit record.

## Read the authority of an admitted command

The Chain stamps `origin` from the admission path. It verifies the producer and grant before assigning a position. Each authenticated command carries `actorName`, `actorVersion` and the verified identity in `claims.identity`. Only a Session supplies `sessionName`, `nodeId`, `sessionId` and `sessionIndex`.

For a fresh authenticated direct call or Session push, `AggregateChain` or
`ServiceChain` looks up the exact owner release and Actor version in the
accepted SystemSpec. The Actor must actively grant the requested command
version. The executable release checks that same grant before decoding the
payload. For example, Member’s permission to send a message gives Admin no
permission to send one.

On a known release, a missing or stale grant returns
`command-admission-grant-invalid` even if the payload is malformed. The Chain
rechecks the grant and expiry before appending. A refusal leaves the admitted
position and the Node’s producer checkpoint unchanged.

| Origin           | Producer and retained evidence                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `direct`         | An authenticated Actor supplies verified facts, including optional `expiresAt`. A trusted caller supplies the complete payload under the release’s explicit grant. |
| `session`        | Verified Actor facts, Session and Node coordinates, and `pushIndex`                                                                                                |
| `initialization` | The owner release, declaring Actor and contract coordinates identify the Session initializer. Verified Actor facts come from the fresh authorized open.            |
| `scheduled`    | The Aggregate or Service address and the occurrence's authored `key` and scheduling `sourceIndex`. A standalone Agent retains its installation and producer position. |
| `operation`      | The destination command carries the source address, `sourceIndex` and `operationIndex`. The destination release must grant the contract.                           |
| `subscription`   | A private update carries the publisher name and version, `sourceIndex`, a scoped payload and `admittedAt`.                                                         |
| `continuation`   | The emitting Chain retains `sourceIndex`, `operationIndex` and the frozen input for the private command.                                                           |

Every direct invocation receives a fresh ID. A trusted call requires the exact contract version in the addressed release’s `contracts`. Omitting Actor fields grants no authority. Only verified subscription delivery can admit subscription updates.

For a [subscription update](/handbook/system-runtime#deliver-an-actor-selection), the Chain acknowledges the assignment as soon as it commits. The admitted row has no original release or outcome. Each release evaluates the update in order and publishes its own result, including an empty set of operations for an unrelated subscription.

The emitting Chain assigns each continuation its own `id` and a new `aggregateIndex` or `serviceIndex`. It checks the parent ID during delivery. The child encodes the frozen operation `payload` and `outcome`.

- A command operation also retains its `declaration` with the parent contract and `operationKey`, plus `extension: true` for an extension.
- An external request uses the provider assignment at the recorded source position and omits `declaration`.

Only the recorded operation can issue the continuation. No Actor grant or
credentials travel with it. A Session or direct caller cannot submit it.

- For a recorded command, the emitting VersionRepo's `prepareCommandOperation` resolves the unique operation key on the parent contract or extension. The Chain's `prepareCommandContinuation` checks the frozen binding against the emitting release's `SystemSpec`. Before appending, the Chain checks the pending row, saved settlement and any retained parent ID.
- For external work, `admitExternalContinuation` compares the parent position and declared continuation with the pending assignment and checks the exact submission retained by the emitting VersionRepo.
- On execution and replay, `validateContinuationGrant` checks the originating release's declaration. The VersionRepo decodes the frozen input and supplies the admitted child's ID as `commandId`.

## Admit a scheduled command

The designated Aggregate or Service release offers a due occurrence from its
owner or Actor projection. `sourceIndex` is the scheduling evaluation's
`aggregateIndex` or `serviceIndex`. The Chain uses `(key, sourceIndex)` within
that owner to find an existing admission. For fresh work it checks the
addressed release's grant for the offering hook and exact contract version.

`AggregateChain.admitScheduledAggregateCommand` and
`ServiceChain.admitScheduledServiceCommand` commit the command and occurrence
together. The commit fixes the admitted ID, position, addressed release and
payload. A retry can recover that admission before evaluation. Acknowledgement
or replay retires only the exact occurrence, preserving a replacement created
at a later source position. Only original execution can record external
delivery. The original command's domain rules decide whether the recipient or
other subject remains eligible.

## Admit an Agent command

`AggregateChain.admitFromAggregateAgentNode` and
`ServiceChain.admitFromServiceAgentNode` check the producer and active
installation. For a fresh `pushIndex`, the Chain requires the next consecutive
position and the exact release and contract version granted by the Agent’s
[command schedule](/reference/sdk#agent-command-schedules). The command
must be claims-free. The Chain checks the resource ID and integer `dueAt`
and rejects extra payload fields. A rejection leaves both the admitted
commands and producer position unchanged.

The Chain commits the admitted command and producer position together.
Its reply contains `agentVersion` and `acknowledgedPushIndex`. A covered
retry from that active installation must match the original command and payload
to recover the acknowledgement without another admission. Each release replays admitted commands through
its own contract lineage, independently of current schedules.

## Execute the oldest pending original

1. The original outbox reads one pending row and opens the subscriber for its recorded `aggregateVersion` or `serviceVersion`. For the game, `finalizeCommandSubscriber` calls `finalizeCommandRows`, then `finalizeCommand`. For a Service, `executeCommandSubscriber` calls `executeCommandRows`, then `executeCommand`.
2. For position **N**, the VersionRepo first looks for an already committed result. Otherwise it replays finalized commands through **N − 1**, then rechecks local progress under the execution permit. On every uncommitted authenticated attempt, the addressed VersionRepo calls the pinned Actor’s [read-only access policy](/handbook/actors-and-authorization#handle-revocation-and-outages) with the admitted identity and claims. Pinned Aggregate reads finish before the SQL write transaction. The admitted command remains eligible for original execution after credential expiry. A definitive denial skips guards and writes.
3. `materializeCommandTx` checks contiguous progress and samples `finalizedAt` for the original. Guards, the program and model writes share this transaction and logical time. The Actor guard reads its policy database. The shared guard and program read through the Actor’s selection. The VersionRepo checks shared writes against the selection before and after applying the batch, then runs the extension in the same savepoint. A refusal rolls back both sets of writes. The original freezes outgoing work in authored operation order without calling a provider in the transaction.
4. The VersionRepo commits resource changes, its change index and `materializationHead` with the complete evaluated command in its publication outbox. An evaluated command preserves the admitted input and adds ordered `operations`, `outcome` and a release-local `dispositionChainHash`. For an Actor command the original execution decision is either `ActorAccessDenied` with `actor-access-denied`, or `Authorized` with the exact access facts even if a guard or write failed. A declared failure has no operations. A defect that aborts materialization leaves the original pending and blocks later originals on this Chain.
5. The subscriber returns that evaluated command. The Chain’s `recordOriginalCommandOutcomeTx` compares the admitted input, verifies the preceding position is finalized, then saves `outcome`, the access decision and the pending command and external deliveries with the new finalized position. A retry must match both the saved decision and outcome. It creates no new deliveries. Both success and failure let the next original proceed.

Suppose a command creates a profile, records a notification and then writes a second profile. If the second name changes when its JSON codec encodes and decodes it, `applyOperationTx` reports `operation-json-codec-invalid`. Both `AggregateVersionRepo` and `ServiceVersionRepo` roll back the business savepoint, including the first profile, any extension writes and the notification. They commit a failed `outcome` with zero operations and advance the release’s checkpoint.

The same rule applies to declared refusals, model conflicts such as
`operation-unique-conflict`, and authored exceptions such as
`contract-guard-failed` or `contract-program-failed`. It applies when a parallel
release [evaluates an ordinary command for the first time](/handbook/version-history).
Two cases require the release to stop before the input instead.

- A required subscription update or the restoration of committed operations must apply in full. Skipping a conflicting write would leave later commands reading stale rows.
- A failed SQL read, corrupt stored row, interruption or rollback failure aborts materialization. The transaction remembers a failed read even if authored code catches or replaces the error. When the commit result is uncertain, recovery checks for the saved evaluation before deciding whether the program can run.

Only the addressed release supplies the originating Session’s private resolution. The live Session receives the failure once. Agent commands have no execution callback.

A lost execution reply can leave the resources ahead of the finalized position. Redelivery recovers the exact result from the publication outbox or [version history](/handbook/version-history). Missing committed output stops recovery. Running the program again could duplicate its effects.

## Publish private command history

For authenticated Session and direct commands, `AggregateChain` and
`ServiceChain` commit a complete pending delivery in the same transaction as
the original outcome. A replay on another release cannot replace that result.
Trusted direct commands, initializers, child operations and continuations have
no human submission to publish. Compaction of the owner log leaves unacknowledged
deliveries intact.

An alarm drains the oldest pending owner position for each destination into
`AggregateActorChain.appendOriginalCommand` or `ServiceActorChain.appendOriginalCommand`.
A failure or 30 seconds without a reply releases the destination for retry.
The same row stays pending until acknowledgement. Other identities can advance
independently. The receiving Chain assigns consecutive `actorCommandIndex`
values while retaining the sparse `aggregateIndex` or `serviceIndex`. It
acknowledges an exact retry at the existing position and rejects a contradiction.

Each Chain copies older rows into its Actor command Archive before retiring
the local copies. `AggregateSessionApi.getCommandHistory` and
`ServiceSessionApi.getCommandHistory` derive the destination from verified
access. A backward page starts strictly before the supplied Actor position.
The public rows omit raw claims, private access facts, Node push coordinates
and delivery state.

Private history and [selected changes](/handbook/selected-views) can arrive
in either order. Suppose Alice’s fourth command succeeds on v2 and fails
when v1 evaluates it. Both readers see the original success at private
position 4. The v1 selection receives an empty delta. If Bob submitted a
command just before Alice’s fourth, her private position is still 4 while
the owner position is 5.

## Follow a result or a recorded command

An admitted command with an original release has `outcome: null` until its Chain records the original
evaluation. A finalized `outcome` has one of two shapes.

- `{ _tag: 'Success', success, finalizedAt }` includes a successful JSON value, even when that value is `null`.
- `{ _tag: 'Failure', failure, finalizedAt }` includes the public failure.

Branch on `outcome._tag`. Recovery and replay preserve the original
`outcome.finalizedAt` even when a parallel release reaches a different result.

Direct execution uses `AggregateChain.executeCommand({ aggregateIndex })` or `ServiceChain.executeCommand({ serviceIndex })`. The Chain advances unfinished originals through that position and retrieves the complete evaluation from the admitted release. The addressed VersionRepo checks its publication outbox before reading the VersionChain. The Chain can also use a compacted row directly when its publisher is the admitted release. After compaction another release’s history can identify the original release, even when its own result differs.

The caller checks the ID and index before using the outcome or following external operations. Recorded delivery also verifies the producer address, source and operation positions, destination, contract and payload. [Foreground System execution](/handbook/external-work#foreground-execution-and-alarm-recovery) checks each admitted external continuation by ID and index.

Selection startup needs the receiving release’s own evaluation. `SystemRepo` calls `executeCommandsThrough` on the Chain, then `catchupCommands` and `readEvaluatedCommand` on that VersionRepo. The last call reads pending publication or retained history. Replay page reads and evaluation reads leave execution progress alone.

A [recorded command](/handbook/external-work#call-another-owner-through-its-command-boundary) starts another admission. A sending Service can ask the Reservations Service to confirm a reservation, then record the decision locally.

1. The source Chain’s `commandOperationOutbox` sends the oldest unresolved operation to each destination Chain. It identifies the operation by source Chain, `sourceIndex` and `operationIndex`. Gaps are legal because other operations can address other owners.
2. The destination checks its latest assignment before consulting current grants. An equal position recovers the same ID and index after comparing the frozen input with local or published history. A lower position is stale. Lost replies, conflicts, capacity errors and other unproven refusals leave delivery pending. The source retries the same operation.
3. The source checks the echoed position, calls `executeCommand` on the destination Chain and verifies the admitted ID, index, provenance and input. For a refusal, the destination Chain must prove `command-admission-grant-invalid` for the exact destination, producer, position and recorded command. A missing declaration or a bare error code cannot establish that proof. The source logs the diagnostic and saves `{ _tag: 'AdmissionRefused' }`.
4. The source saves either settlement as `commandOperationOutbox.destinationOutcome` **before** sending the next operation to that Chain. The next admission could overwrite the only assignment needed to recover a lost reply. Other destinations progress independently.
5. If the operation names a continuation, the emitting Chain freezes the original payload and saved settlement. It appends the private command and deletes the pending row in one transaction. After an interrupted append, recovery reuses the stored settlement. With no continuation, the Chain clears the settled row directly.
