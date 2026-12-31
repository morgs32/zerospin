---
name: zerospin-submit-commands
description: >-
  Use when validating or staging Zerospin aggregate or service session commands,
  tracking their identities, or handling optimistic, admission, execution
  and later external outcomes. Session construction and contract authoring are
  separate tasks.
metadata:
  purpose: Submit ordinary session commands and distinguish each completion and failure boundary.
  type: core
  library: '@zerospin/sdk'
  library_version: '38.1.1'
requires:
  - zerospin-parallel-models
---

# Submit and observe session commands

Values typed as `ICommand` or any encoded, admitted, retained, or evaluated command remain commands. Never call these values “receipts” in variables, comments, documentation, or explanations. Use `admittedCommand`, `retainedCommand`, or `evaluatedCommand` as appropriate.

First load `pnpm exec intent load @zerospin/sdk#zerospin-parallel-models` and
apply its model-data invariant throughout this task.

1. Use an initialized session and its exact public contract map. Import
   `validateAggregateSessionCommand`, `stageAggregateSessionCommand`,
   `validateServiceSessionCommand` and `stageServiceSessionCommand` from
   `@zerospin/sdk`. Each takes `{ session, contractName, payload }`.
   Names and payloads follow the selected Actor's explicit contract grant. Put named business IDs
   and all other contract inputs in that payload. `resourceId` belongs to model
   operations, not command invocation.
2. Use synchronous validation to rehearse guards, programs and operation
   application. It returns `IResult<void>` and rolls back changes with disposable
   IDs. Recognized refusals remain silent. Validation cannot reserve authority or
   predict admission or the execution outcome. Staging reevaluates.
3. Aggregate and service staging return an `IResult` synchronously after local
   optimistic work commits in the Session replica and the browser attempts a
   best-effort journal write. If journaling fails and the tab closes before
   Node retention, the edit can be lost. The Session owns background handoff
   and reconciliation. Branch on
   `_tag`: `Failure` carries `failure`; `Success` carries the Session submission in `success`.
   Retain `(success.sessionId, success.sessionIndex)` for correlation; it has no canonical ID. `success.stagingOutcome.result` is the local
   result. The addressed release originally executes the admitted command and
   retains its `outcome`. Inspect `outcome._tag` and read `outcome.success`
   or `outcome.failure`. Both branches carry the original `outcome.finalizedAt`. A
   different release's replay outcome describes that release's evaluation.
   Replay cannot resolve the originating submission a second time.
4. Keep the Session coordinates across handoff retries. Connected
   `AggregateNode.accept` and `ServiceNode.accept` retain the immutable original
   with the Node's `nodeId`, a new `nodeIndex` and a private `pushIndex`. The
   receiving AggregateChain or ServiceChain assigns the canonical `id` on first
   admission. `StandaloneAggregateNode` derives its local execution ID from its
   own `nodeId` and `pushIndex`. The Node can resolve the original from the
   selected final, even when no resources changed. The Session reconciles its
   overlay when it installs the covering Node view. The addressed release’s
   guards can refuse a locally successful action. Do
   not restage after an uncertain delivery to simulate transport retry.
   Received `exposedDelta` applies authoritative recorded changes. Optimistic
   replay evaluates only unresolved original inputs against the updated baseline;
   it does not rerun finalized contracts to reconstruct their changes.
5. In React, pass `{ onFailure }` as the managed session hook's third argument
   to observe new nonterminal failures before initialization and through recovery.
   Other hosts subscribe to changed nonnull `session.store.failure` occurrences
   with `status !== 'failed'` and release that subscription with their lifetime.
   Avoid toasting the same returned staging refusal separately. Terminal React
   errors reach the nearest app error boundary through `SessionReady`. Observe
   provider evidence and domain completion through live queries; those outcomes
   belong to a later continuation. Never wait for persistence, delivery or original
   execution before navigation, cleanup or account changes. Use existing checks
   for authored behavior and state any runtime verification gap.

Admitted commands have a single `origin` and applicable fields at the command
root. Session submissions require their complete Node tuple. Direct calls and
automatic Agent commands omit that tuple. The emitting Chain admits a private
`origin: 'continuation'` command only for the exact recorded operation. It has
its own `id` and position and carries `sourceIndex` and `operationIndex`.
A command operation also retains its issuing `declaration`. The continuation
program receives the child's `commandId`, frozen `payload` and typed `outcome`.
A Session guard failure before recording work creates no continuation.

## Trusted direct execution

In a trusted backend, bind the exact release. Call its trusted `contracts`
directly or select an Actor using your existing authentication result.

```ts
import { makeSystemApi } from '@zerospin/sdk/server';

const api = makeSystemApi({ url, secretKey });
const marketplace = api.getServiceApi(marketplaceServiceReleaseV1);
const create = marketplace.createProduct(product);
const team = api.getAggregateApi(teamV2, teamId);
const send = team.actors.member({ identity, claims }).sendMessage(input);
```

Run each Effect once. Use `makeActorApi` to verify Actor credentials at the
command boundary.

```ts
import { makeActorApi } from '@zerospin/sdk/server';

const api = makeActorApi({ url });
const team = api.getAggregateApi(teamV2, teamId);
const send = team.actors.member({ credentials }).sendMessage(input);
```

Omit identity-bound payload fields when calling an Actor by either API. Supply
the full payload to a trusted release command. When binding an Actor with
`SystemApi`, supply verified identity, exact claims and optional `expiresAt`.
`SystemApi` binds the protected fields from that identity. The addressed
release enforces access and guards without verifying credentials or opening a
Session. A named `seeds` export of type `ISeedProgram` receives the bound
System API. Stop a sequential seed on the first business failure.

Pre-admission refusals fail the Effect. A lost reply produces
`command-admission-uncertain`. A `command-wait-failed` error means the command
was admitted. The SDK never resubmits automatically. `AggregateChain` or
`ServiceChain` assigns a fresh command `id` on each admission, so design for
repeated business attempts.
A recorded delivery retries the same frozen input and source position. It
recovers any existing assignment. Only a verified refusal for that exact
operation yields `AdmissionRefused` to a private continuation. Lost, stale
or conflicting replies leave delivery pending.

Inspect `outcome._tag` on the original `ICommandOutcome`. A finalized
refusal is available as `outcome.failure`. Direct commands wait for evaluation
of their declared external continuations and return the parent's original outcome. An attachment can fail after a
successful send. Ordinary outgoing commands proceed independently. A verified
content conflict fails the wait and preserves the original outcome.

For failure presentation, confirmation, or uncertain delivery, read
[completion boundaries](references/completion-boundaries.md).

An Agent declares `commandSchedules` for Agent-only owner contracts. Each
`dueAt({ row })` returns an integer timestamp or `null` from committed fields.
When a deadline arrives, Zerospin enqueues `{ resourceId, dueAt }` with the
original timestamp. The owner contract rechecks eligibility and performs any
writes. The Agent observes committed changes and receives no result callback.
