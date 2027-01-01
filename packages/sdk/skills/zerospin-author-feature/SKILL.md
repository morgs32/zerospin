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
their intent, and any deadline that should cause an owner or Actor hook to schedule a command. If a proposed command only describes a storage operation, find the
domain action that should own that operation.

Trace that action through existing models, commands, session selections and
queries, and scheduling hooks. Identify what each consumer needs to observe and
which actions must execute durably.
Session selections may already expose the required domain facts; verify which
component owns subsequent execution rather than assuming observation supplies
orchestration. Add fields, contracts or coordination only for demonstrated gaps.

Browser service data belongs in authenticated actor selections and a service
session's local query database. A trusted backend can bind the exact Aggregate or
Service release through `makeSystemApi` from `@zerospin/sdk/server` and run
a named `queries` method to read the owner's committed facts.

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
   `@zerospin/sdk`; use `@zerospin/sdk/server` for owner releases, `makeSystem`
   and `makeConfig` in the backend graph. Put each concrete version in its own
   defining file and [call the Zerospin constructor directly with an inline object literal](../zerospin-parallel-models/SKILL.md#call-zerospin-constructors-directly).
   Authored versions are positive safe integers, starting at `1`,
   and advance independently per named declaration. Register releases with numeric
   keys such as `{ user: { 1: userReleaseV1 } }`. A containing release's new version
   does not bump unchanged models or contracts. Import declarations directly and
   list models explicitly.
3. For a new declaration, author with `makeModel` and
   `makeContract`. Changes to an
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
   the resource being changed. Guards read selected state and the completed payload,
   refusing through inline declared `failures`. An authored shared program
   yields or returns a recording Effect on at least one path. Conditional
   evaluation can return early with no operations. Use queries for read-only
   work. When all command work belongs on the server, omit the shared program
   and bind a recording extension to the exact contract on its owner release.
   A program returns only the domain result. Declare its result codec when
   needed. Omission means void. Evaluation collects a checked
   batch and applies nothing; the surrounding transaction applies it. Keep
   provider callbacks outside ordinary guards/programs. The same program may
   record model, command and same-family external operations. Browser
   staging validates the complete batch and applies only model operations.
   Only original execution on the addressed owner release prepares outbound
   work. Reads do not see model changes recorded earlier in the batch.
4. Register every contract with its owner release using the exact shared
   declarations.
   If the contract is not on an aggregate/service release it's not supported.
   Actor and session exposure and runtime lineage do not grant
   support independently. New commands use the exact contract version registered
   on their addressed release; replay may adapt historical payloads. An Actor grants
   active commands in `contracts`. Its Session selects a subset compatible
   with the Actor’s `exposedModels`. Enable the Session with `session: {}`
   or supply `session.initialize` for fresh-open
   provisioning through an exact owner release `contracts` grant and check
   `outcome._tag` for a failure before completing open.
   Assemble owners with `makeAggregate` or `makeService`, then register them in
   `makeSystem`. Preserve the deployed `systemId`. Keep authentication, Actor
   guards, providers and external continuations on the backend. A shared
   `makeCommandOperation` imports its exact continuation, so keep that
   declaration browser-safe or declare the operation in a server extension.
   Shared programs run on selected rows for every Actor, including `system`.
   Authorize any additional canonical effects of a server-only extension
   in the Actor guard.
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

Import `modelId` and `modelRef` from `@zerospin/sdk` and use stable
`defineModel` identities. `modelId({ model: site })` declares an ID value, including
payloads and cross-owner IDs. `modelRef({ model: site, relation: 'site', inverse: 'pages' })`
adds a local SQL/query relationship. The owning aggregate/service release selects
the Site version. Neither helper retains another model's `.table` object or grants
model authority. Generic SQL tables declare scalar `references` metadata using
logical table/column names. Keep model and operation declarations exact within
the owner.

## Scheduled commands

Declare an ordinary contract in the exact hook’s `scheduledContracts` map. In
`onEvaluatedCommand`, read the observer’s committed view and call
`scheduleCommand(contract, { key, at, payload })` or
`cancelScheduledCommand(key)`. Use a stable key scoped to the owner and an
absolute millisecond deadline. The hook must derive its choices deterministically
from the evaluation and local rows.

An Aggregate or Service owner hook runs once per evaluation per release. Use an
authorized Actor hook for member-specific decisions. Use distinct keys for
independent jobs and recipients. Set the owner's `scheduleDispatcher` to the
release that offers due work. The Aggregate instance or Service issues the
command and the contract checks current eligibility at original execution.

In a harness test, execute an owner command, advance the test clock, and call
`harness.flush()`. Cover cancellation and the exact deadline when they affect
the authored behavior.
