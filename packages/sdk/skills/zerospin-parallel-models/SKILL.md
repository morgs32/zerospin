---
name: zerospin-parallel-models
description: >-
  Use before designing or changing any Zerospin feature. After seed, models
  change only by command execution or replay. Original execution uses the
  addressed release. Aggregate predecessors supply initialization history.
  The Service canonical selection controls adopted history.
metadata:
  purpose: Preserve command-driven data provenance across Zerospin's parallel models.
  type: core
  library: '@zerospin/sdk'
  library_version: '46.0.0'
sources:
  - 'morgs32/zerospin:packages/system-worker/src/AggregateVersionRepo/materializeCommandTx.ts'
  - 'morgs32/zerospin:packages/system-worker/src/AggregateVersionRepo/replayCommands/replayCommand.ts'
  - 'morgs32/zerospin:packages/system-worker/src/aggregateProjection/applyEvaluatedCommands/applyEvaluatedCommandsTx.ts'
  - 'morgs32/zerospin:packages/core/src/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx.ts'
---

# Zerospin parallel models

**After seed, all data in Zerospin's parallel models must be created or changed
only by command execution or command replay.** This applies to creates, updates,
deletes, and moves. An Aggregate or Service `branchFrom` initializes its models from the
declared predecessor's command-derived resources and adopts its evaluated history
through the same inclusive checkpoint. Both releases bind identical model names
and versions. The child evaluates subsequent admitted commands under its own release.

**An admitted session command originally executes on its addressed owner
release.** Bind the session to the exact registered release, Actor and contract
versions. The Service `canonical` setting selects the ServiceChain's adopted
published history.

For example, a session bound to User release 2 can execute its granted
`starTask` command. If release 1 lacks the contract, it records an unsupported
replay outcome and applies no star.
Release 2 retains its own outcome and operations. Both releases use the
original `outcome.finalizedAt`. Only the addressed release supplies the
original `outcome` for the submission.

**Owner Chains stay in place across authored releases on compatible storage.**
The AggregateChain identity is the System, Aggregate name, and Aggregate ID.
The ServiceChain identity is the System and Service name. Each owner release
has its own VersionRepo and VersionChain and replays shared retained history.
For an Aggregate `branchFrom`, the final predecessor resource page determines
the branch point for that Aggregate instance. A pending branch pins the
compaction floor while original commands execute on their addressed releases.
An Aggregate `rebuildFrom` evaluates its predecessor’s commands through the
admitted position at enrollment. Both receive the subsequent finalized commands
from `AggregateChain`. `ServiceChain` reads
its adopted prefix from the prior VersionChain until the selected canonical
release durably publishes through that prefix.

Browser optimistic execution, original execution, and replay materialize model
data through commands. Parallel aggregate releases consume the same retained
command history. A release's first evaluation runs its own Actor guard,
selection, contract guard and program against its model state at the original
logical time.
A recorded access denial skips evaluation. Authorized input uses the
original verified identity, claims and private access facts, adapted
independently for the receiving Actor. No authentication or membership
read runs during replay. Reconstructing a release with retained
immutable output replays its recorded model operations at the retained timestamp
and republishes that exact complete output without evaluating again. Missing original
release output fails recovery rather than inventing replacement identities.

Authentication, admission, queries, render effects, external requests, and
administrative helpers must not directly create, backfill, synchronize, or repair
model rows. Express persisted domain changes through registered commands and
their recorded model operations. External observations become model data only
through a private continuation; running a provider request is not a
model write.

For either subscription direction, set `subscribable: true` on the publishing
Actor in `makeActor` or `upgradeActor`. Later Actor versions inherit the opt-in.
Declare `exposedModels` and `selections` without a Session, authentication,
authorization, guards or grants. Aggregate publishers must expose the exact
source model objects. Service publishers can use `makeLimitedModel` to expose
fewer fields. An Aggregate publisher can bind the verified subscriber's
`serviceName`. A Service publisher can bind the verified subscriber's
`aggregateName` and `aggregateId`.

Key each subscription by the publishing Actor’s exact name and pin the source
definition, release version and registered Actor. A consuming Service can use
`subscriptions: { invitationPublisher: { aggregate: team, version: 2, actor: invitationPublisherV1 } }`.
A consuming Aggregate can use
`subscriptions: { memberProfilePublisher: { service: users, version: 1, actor: memberProfilePublisherV1 } }`.
Each model name must be unique across owned and subscribed models.

Import the exposed model directly in contracts, Actors, queries and Sessions.
For a limited exposure, use the limited declaration. Keep executable Actor
and release imports out of the browser. List only owned models in the release’s
`models` input, including explicit additions on upgrade. Actor reads never
add a model to the owner. Pass the release to `makeQueryDbVersion` for both
owned and subscribed models. Use `modelId` for an ID from a subscribed model.
An owned model cannot use `modelRef` to reference a subscribed row.

An Aggregate Session lists models from Service subscriptions
under `serviceModels`. A Service Session lists Aggregate subscriptions under
`aggregateModels`. Address each such row with
`sdk.whereSource(model, { aggregateId, id })`. Only the framework can update
subscribed rows. It uses each subscription’s private `startSubscription`,
`applySubscriptionDelta` and `endSubscription` contracts. Keep those names
out of release and Actor grants.
Use the consuming Actor for user authentication and authorization. Keep
business decisions such as accepting an invitation in explicit contracts.

For cross-owner actions, an ordinary program or its extension may record
`makeCommandOperation({ destination: { service: ownerDefinition, version }, contract })`
from `@zerospin/sdk` in its named operations. Aggregate destinations use
`{ aggregate: ownerDefinition, version }` and require `aggregateId` when recording.
The exact owner definition and claims-free ordinary contract must be registered
in that destination release of the same System. The
destination executes its own ordinary command to materialize its models. Original
source execution freezes the ID-less destination command input. Its receiving Chain assigns the ID on first admission. Browser staging,
optimistic rebasing and materialization validate descriptions without producing
authored outbound work or allocating destination command IDs. Source replay
never dispatches authored command operations.
Destination releases replay their own admitted command history. Changing a
historical derivation does not regenerate downstream commands: changed downstream
facts require an explicit new source command. An optional private continuation
runs in the originating release after the destination's original execution or
a proven admission refusal. It can read and change only local models. Selection
updates and independent schedules can follow those changes.
Declaring the continuation on the operation registers it implicitly in the
execution inventory. Replay uses the frozen `{ payload, outcome }` at the
continuation's own position, including after the operation is withdrawn.
When the destination admitted the command, its original outcome supplies the
frozen settlement.

On a release's first evaluation of a historical command, its Aggregate or
Service extension runs only when the originating release also declared an
extension for that command. It runs after the shared writes pass the initial
and final Actor selection checks. An extension-only ownership transfer stages
with no optimistic move. The committed selection reflects the move after
canonical execution. Replay applies eligible local extension writes without
allocating or dispatching new outgoing work. The receiving release records its
own outcome. Reconstruction from retained output applies the recorded model
operations without running the extension again.

Framework projections and snapshot installation transfer command-derived state;
they do not introduce another producer of model data. Admission/history/delivery
rows and materialization checkpoints are runtime bookkeeping rather than authored
model data.

A received `exposedDelta` carries authoritative resource changes and is applied
directly. After that baseline changes, optimistic replay reevaluates only original
commands still awaiting final evidence, using their complete payloads and current
model reads. Finalized contracts are not rerun to derive an exposed delta.

<!-- zerospin:agent-rules:start -->

## Call Zerospin constructors directly

**Never write an application factory that wraps a Zerospin `make*` constructor.**
Call the constructor directly where you define each declaration or release.
Pass its configuration as an inline object literal. Never forward a props
object, spread a shared configuration into the call, or build it with a helper.
Reuse named models, actors and contracts as values inside the literal.

For example, `userAggregateReleaseV2.ts` declares its own release.

```ts
import * as server from '@zerospin/sdk/server';
export const userAggregateReleaseV2 = server.upgradeAggregate({
  rebuildFrom: userAggregateReleaseV1,
  version: 2,
  actors: { user: userActorV2 },
});
```

A helper such as `makeUserAggregateRelease(version, contracts)` hides which
models and actors each release selects. Inline its underlying SDK call at each
release declaration and delete the wrapper.

## Registered releases and history

Queries address a registered release directly. Verify its materialization
progress before assuming it has consumed a given command. Evaluate Service
promotion and release retirement separately from changing the release that a
consumer addresses.

## System registry changes

Before changing any `system.ts`, present the user with exact before-and-after
snippets of every proposed change and ask for approval. Wait for approval before
making the approved changes. The agent may then make those changes.

<!-- zerospin:agent-rules:end -->

Before proposing a cross-model read, hydration, or synchronization helper,
identify the owning model and the commands that materialize the required facts.
When required data is missing, diagnose seeding, declarations, command flow,
replay, and selections. Do not create a second write path to compensate.
