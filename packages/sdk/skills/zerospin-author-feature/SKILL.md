---
name: zerospin-author-feature
description: >-
  Use when designing a Zerospin feature, adding models or ordinary commands,
  choosing aggregate versus service ownership, or registering a feature in a
  System. Route provider effects to zerospin-external-work before designing
  models. Browser/React session setup is a separate task.
metadata:
  purpose: Define owned data and typed ordinary commands with exact release registrations.
  type: core
  library: '@zerospin/sdk'
  library_version: '37.1.0'
requires:
  - zerospin-parallel-models
---

# Author an owned Zerospin feature

First load `pnpm exec intent load @zerospin/sdk#zerospin-parallel-models` and
apply its model-data invariant throughout this task.

Follow the [System registry rule](../zerospin-parallel-models/SKILL.md#system-registry-changes):
present exact before-and-after snippets and obtain the user's approval before
changing `system.ts`.

**Start with the domain.** Describe one real action in the words of the person
performing it. Name the models they would recognize, the command that records
their intent, and any deadline that should cause an Agent to schedule a command. If a proposed command only describes a storage operation, find the
domain action that should own that operation.

Trace that action through existing models, commands, session selections and
queries, and Agent behaviors. Identify what each consumer needs to observe and
which actions must execute durably.
Session selections may already expose the required domain facts; verify which
component owns subsequent execution rather than assuming observation supplies
orchestration. Add fields, contracts or coordination only for demonstrated gaps.

Browser service data belongs in authenticated actor selections and a service
session's local query database. Services do not declare named query callbacks,
and an aggregate session has no general service-read capability. Backend-only
administrative reads use typed SystemApi selections; do not introduce a read-only
command merely to retrieve another owner's facts.

If completing the action requires a provider call, load
`pnpm exec intent load @zerospin/sdk#zerospin-external-work` and design the
command → external request → recorded continuation flow first. Derive persisted
domain fields from what callers need to observe. Do not duplicate framework-owned
pending work or continuation history in application models.

1. Read the application's existing declarations and installed SDK types. Choose
   an aggregate for independently identified instances or a service for shared
   data. Keep every model and recorded mutation inside its owner; resource IDs
   and aggregate instance IDs are different identities.
2. Import shared models, ordinary contracts and primitives from
   `@zerospin/sdk/browser`; use `@zerospin/sdk` for owner releases, `makeSystem`
   and `makeConfig` in the backend graph. Put each concrete version in its own
   defining file and [call the Zerospin constructor directly with an inline object literal](../zerospin-parallel-models/SKILL.md#call-zerospin-constructors-directly).
   Authored versions are positive safe integers, starting at `1`,
   and advance independently per named declaration. Register releases with numeric
   keys such as `{ user: { 1: userReleaseV1 } }`. A containing release's new version
   does not bump unchanged models or contracts. Import declarations directly and
   list models explicitly.
3. For a new declaration, author with `makeModelVersion` and
   `makeAggregateContractRelease` or `makeServiceContractRelease`. Changes to an
   existing declaration **must use its matching upgrade API** and the exact prior
   declaration; load `@zerospin/sdk#zerospin-evolve-declarations` first. Do not
   create disconnected V2 declarations. Put every business input in `payload`, including
   named IDs such as `instanceId` or `reservationId`. Declare readable `models`
   as `{ model, fields: [...] }` projections. Pass the imported model directly
   when reading in a guard or program, for example `yield* db.findFirst(itemV1)`. The ID is always available; an empty field list grants
   an ID-only read. Declare every other field used in results, filters, ordering
   or relations. The selected owner model must retain the projected read shape.
   Recheck
   existence, ownership and current eligibility on every evaluation. Named
   `operations` grant exact recording permissions; their `resourceId` identifies
   the resource being changed. Guards read invocation state
   and claims, refusing through inline declared `failures`. Programs yield or
   return recording Effects and return only the domain result. Declare its
   result codec when needed; omission means void. Evaluation collects a checked
   batch and applies nothing; the surrounding transaction applies it. Keep
   provider callbacks outside ordinary guards/programs. The same program may
   record model, command and same-family external operations. Browser
   staging validates the complete batch and applies only model operations.
   Only original execution on the addressed owner release prepares outbound
   work. Reads do not see model changes recorded earlier in the batch.
4. Register every contract with its owner release using the exact shared
   declarations.
   If the contract is not on an aggregate/service release it's not supported.
   Actor, Agent and session exposure and runtime lineage do not grant
   support independently. New commands use the exact contract version registered
   on their addressed release; replay may adapt historical payloads. A session
   bound to a registered release can invoke the contracts granted
   by that release. An older release that lacks the new
   command retains a local unsupported outcome without applying its operations,
   so do not assume its view includes the newer command's effects. Only
   session-invoked contracts also require registration
   in the actor capability and session's public contract map. Internal system commands,
   including aggregate provisioning through `authorize.executeCommand`, remain
   outside those public maps. Ordinary guards also
   run authoritatively; owner guards add distinct policy. Assemble owners with
   `makeAggregateRelease` or `makeServiceRelease`, then register them in
   `makeSystem`. Name/version keys must match. Preserve the deployed `systemId`;
   keep provider requests, external continuation implementations, owner guards
   and authentication outside the browser graph. The ordinary program and its
   pure command/external operation definitions stay shared. Ordinary actor commands retain
   selected-row reads; use an explicit claims-free internal ordinary command for
   canonical private derivation.
   Declare all contract upgrades before `makeSystem`. Successful composition
   finalizes every reachable lineage node and refuses later extension,
   including through a shared System.
   `makeSystemSpec` compiles exact release bindings and complete owner-scoped own
   contract-version facts, including historical codecs, then returns one immutable
   SystemSpec with its canonical hash. Authors provide no second registry.
   SystemRepo accepts the whole snapshot atomically; startup and session-ticket
   issuance require the actual compiled hash instead of repeating structural
   comparisons. Historical metadata grants no fresh-command support. Callback and
   executable codec/adapter bodies remain outside the spec guarantee; session-lock
   fields stay selected-version facts.
5. Run existing application type/build checks, including its browser bundle.
   For contained backend behavior checks, load
   `pnpm exec intent load @zerospin/sdk#zerospin-test-authored-behavior` and follow
   the [testing skill](../zerospin-test-authored-behavior/SKILL.md).

When authoring an ordinary create command or wiring its registrations, read the
[ordinary feature example](references/ordinary-feature.md).

## Stable model IDs and local relationships

Import `modelId` and `modelRef` from `@zerospin/sdk/browser` and use stable
`defineModel` identities. `modelId({ model: site })` declares an ID value, including
payloads and cross-owner IDs. `modelRef({ model: site, relation: 'site', inverse: 'pages' })`
adds a local SQL/query relationship. The owning aggregate/service release selects
the Site version. Neither helper retains another model's `.table` object or grants
model authority. Generic SQL tables declare scalar `references` metadata using
logical table/column names. Keep model and operation declarations exact within
the owner.

## Independent Agent releases

Use an Agent when a committed owner row determines when to request work.
Define an Agent-only contract with `sdk.makeAggregateAgentContractRelease`
or `sdk.makeServiceAgentContractRelease`. Pass the unversioned `defineModel`
identity as `resource`. Register the exact contract in the owner release’s
`contracts` map. Only a schedule can grant fresh invocation. Keep Actor,
System and continuation contracts ordinary.

Bind the Agent to the exact registered Aggregate or Service release. Import
the contract and versioned model as values. For example, schedule expiry
only for reservations still awaiting a purchase.

```ts
export const reservationsAgentV1 = sdk.makeServiceAgentRelease({
  serviceName: 'promotion',
  serviceVersion: 1,
  agentName: 'reservations',
  agentVersion: 1,
  commandSchedules: {
    expireReservation: {
      contract: expireReservationV1,
      model: promotionReservationV1,
      fields: ['status', 'purchaseId', 'expiresAt'],
      dueAt: ({ row }) =>
        row.status === 'reserved' && row.purchaseId === null
          ? row.expiresAt
          : null,
    },
  },
});
```

Use `sdk.makeAggregateAgentRelease` with `aggregateName` and `aggregateVersion`
for an Aggregate. Put the Agent under its `agentName` in the owner’s `agents`
map alongside `releases`. Require at least one schedule. Each key equals
`contract.commandName`. Multiple Agents can schedule the same contract.

Keep `dueAt({ row })` synchronous and deterministic. Return an absolute
millisecond timestamp as a safe integer or `null`. Each calculation sees
only `id` and its own declared fields. Maintain cross-row facts with owner
commands. Declare the contract’s reads, operations and dependencies separately.

Zerospin supplies the claims-free payload `{ resourceId, dueAt }`. Check
eligibility at owner execution because a cancellation or extension can race
the original deadline. Use `sdk.upgradeAggregateAgentContractRelease` or
`sdk.upgradeServiceAgentContractRelease` for upgrades. Zerospin preserves
both payload fields in either direction. A different resource or a change
to ordinary invocation requires a new contract name.

Increase `agentVersion` when behavior changes, including changes to `dueAt`.
Persist obligations and any once-only completion facts in owner models.
For notifications, clear pending deadlines on disable and skip missed times
on re-enable. Check those settings again at execution. A delayed command can
satisfy a later occurrence with the same payload. Record durable progress
with the requested work so another delivery observes it.
See [the reminder example](https://github.com/morgs32/zerospin/blob/main/docs/content/guides/server-and-external-work.md#schedule-a-reminder).
Test the schedule by executing an owner command, advancing the test Clock
and calling `harness.flush()`. See the [Agent initialization and delivery walkthrough](https://github.com/morgs32/zerospin/blob/main/docs/content/handbook/checkpointed-agent-initialization.md).
