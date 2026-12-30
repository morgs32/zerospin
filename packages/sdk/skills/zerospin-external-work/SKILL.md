---
name: zerospin-external-work
description: >-
  Use when an ordinary Zerospin program records destination commands or provider
  requests, or when authoring their private continuations. Model-only commands
  and client submission are separate tasks.
metadata:
  purpose: Record ordered commands and external work from one shared program and finalize provider evidence through owned continuations.
  type: core
  library: '@zerospin/sdk'
  library_version: '46.0.0'
requires:
  - zerospin-parallel-models
---

# Author recorded commands and external work

First load `pnpm exec intent load @zerospin/sdk#zerospin-parallel-models` and
apply its model-data invariant throughout this task.

Before choosing a mechanism, distinguish an ordinary command in another owner,
a provider request, and observation of existing domain facts. Use
`makeCommandOperation` for an ordinary command granted by the destination
release's `actors.system.contracts`. Inspect Session selections and
queries for the facts consumers need. Browser reads stay within authenticated
service sessions and their selected local rows. Private backend observations use
the named `queries` methods on a release bound through `makeSystemApi`. Recording a command does not return the destination's retained
`outcome` synchronously. When follow-up work depends on the destination outcome,
declare a release-bound command continuation. A browser session is not needed to
trigger it. Use session selections to observe domain facts and backend Agent
behaviors only when their separate lifetime and coordination fit the requirement.

Separate provider effects, private material and observable domain results.
External implementations are registered only in the originating release's `external` map. Actor and System grants may reuse the same ordinary contract release.
Agent schedules reference Agent-only contracts. Command operations require an
explicit destination `actors.system` grant.

A continuation retains the complete outgoing payload and settlement. Keep
credentials out of both. For a provider write, use a stable business key and a
provider that honors it across overlapping retries. Add application recovery
state only for a domain need, such as reconciling an uncertain payment.

1. Keep one ordinary program in `@zerospin/sdk`. Its named `operations`
   may include model, command and same-family external operation definitions. Both
   optimistic staging and original execution validate the complete ordered batch and
   declared result. Browser staging applies only model operations, preserving
   sparse authored indexes and undo order; it allocates no destination command
   IDs and runs no requests. Original execution on the addressed owner release
   prepares complete outgoing intents and commits them with model changes, encoded result and
   `outcome`. An escaping failure retains no successful output or dispatchable work.
2. Ordinary actor programs retain actor-selected rows and exposed columns.
   Guards receive no operation methods, and reads do not see model changes
   recorded earlier in the batch. Derive command payloads from validated input
   and permitted current reads. A recorded command runs through
   the exact destination release’s `system` Actor grant, selections and guards.
   Use an authorized server-only extension for additional canonical work.
3. Record an ordinary destination command with browser-safe
   `makeCommandOperation({ destination: { service: ownerDefinition, version: 1 }, contract })`.
   Aggregate destinations use `{ aggregate: ownerDefinition, version: 1 }` and
   additionally require `aggregateId` in the recording method's arguments.
   Use the exact `defineService`/`defineAggregate` object retained by the completed
   release and the exact completed claims-free ordinary contract. System
   construction and original preparation resolve and check both objects.
   Matching portable names confer no execution authority. Application code never
   supplies destination command IDs, kind or transport. The source Chain
   retries the frozen input at the same source position until the destination
   settles that exact operation. The destination Chain assigns `kind: 'actor'`,
   `origin: 'recorded'` and the exact System Actor version. It recovers a prior
   assignment before checking fresh grants. Match the ID, index, producer,
   operation and payload against the destination's original evaluation.
4. Treat a refusal as definitive only when the destination proves it for
   the same destination, producer, position and complete recorded command.
   The source Chain logs the diagnostic and saves `{ _tag: 'AdmissionRefused' }`.
   Lost, stale, conflicting or bare error replies leave the operation pending.
   A missing declaration cannot prove a refusal.
   Retry the same frozen input and position. The Chain saves the settlement
   in `commandOperationOutbox.destinationOutcome` before the next admission
   to that destination. A failed local append resumes from the saved settlement.
5. Declare provider work with browser-safe `defineAggregateExternalContract` or
   `defineServiceExternalContract`, supplying name, version, payload and response
   codec. Record `{ payload }` using the exact `.externalOperation` in the
   initiating program. In the backend, use
   `makeExternalContract({ definition, request, continuation })`. The pinned
   AggregateVersionRepo supplies `{ aggregateId, payload, serviceApis }`.
   A Service request receives `{ payload, serviceApis }`. For a pinned Service
   read, declare its release and methods in `serviceApis`.
6. Author retries, schedules and deadlines inside `request`. A provider call
   can repeat until the VersionRepo saves the first observation. Recovery
   then uses the saved observation or resends the exact stored submission.
7. For either operation, import `makeContinuation` from `@zerospin/sdk/server`.
   Declare `definition`, `version`, `models`, `operations` and `program` in
   the emitting family. Set
   `continues` to the exact destination command or pure external definition.
   Supply that continuation on `makeCommandOperation` or `makeExternalContract`.
   The operation registers it implicitly, including when declared by an
   extension. Keep it out of explicit `contracts`, Actor grants and schedules.
   Only that recorded operation can invoke it. Keep the operation on the
   server when it imports an executable continuation. For an ordinary parent
   shared with the browser, declare the operation in a server-only extension.
8. Read `commandId`, `payload` and `outcome` directly in the continuation program.
   `commandId` is the child's own admitted ID. For a
   command, narrow `outcome._tag` to read the original success or recognized
   failure with `finalizedAt`. `AdmissionRefused` has no destination ID,
   position or time. For external work, read the decoded response or
   `IExternalRequestFailure` with `recordedAt`. A usable business decline
   is a response. External work has no `AdmissionRefused` case.
   The continuation can only read and change local models. Extensions belong
   on ordinary contracts. The emitting Chain assigns the child its own position.
   For command delivery, append and pending row deletion commit together.
9. For server-only work following a shared ordinary contract, register
   `makeAggregateContractExtension(source, { models, operations, program })` or its Service equivalent, `makeServiceContractExtension`, in
   the owning release's `extensions` map under that source command name. Give it
   its own read projections and exact operations. Read with the imported model,
   for example `yield* db.findMany(itemV1)`. Shared model operations apply
   before extension evaluation; extension model operations and outgoing intents
   commit in the same source transaction. Failure rolls back both. On first
   replay in another release, its extension runs only if the originating release
   also declared one for that command. It applies target-release model effects
   without dispatching outgoing work again; retained-output reconstruction does
   not reevaluate it. Use this boundary when a browser-safe shared contract
   needs server-owned derivation.

For shared authoring, provider recovery, or originating-chain delivery, read
[recorded external work](references/recorded-external-work.md).

Source replay, additional parallel releases, projections and optimistic rebasing
create no outgoing work or destination IDs. Replay an admitted continuation at
its own position using the frozen input, even after withdrawing its operation.
The receiving release can compute a different local `outcome`. Never repeat the
provider call or destination command to recreate that input. For an Actor
subscription, the source VersionRepo
records selection changes when it first materializes them.
See [parallel models](../zerospin-parallel-models/SKILL.md). Frozen
delivery retries reuse their original command. Destination releases replay their
own admitted command history. Changing historical derivation does not regenerate
downstream commands; changed downstream facts require an explicit new source
command. Projections apply model operations only.
