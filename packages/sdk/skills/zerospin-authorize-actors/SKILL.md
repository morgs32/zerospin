---
name: zerospin-authorize-actors
description: >-
  Use when defining Zerospin actor authentication, admission authorization,
  selected read exposure, or authoritative write guards for application users.
metadata:
  purpose: Keep verified claims, read visibility, admission and canonical write policy in their owning boundaries.
  type: core
  library: '@zerospin/sdk'
  library_version: '37.1.0'
requires:
  - zerospin-parallel-models
---

# Authorize Zerospin actors

First load `pnpm exec intent load @zerospin/sdk#zerospin-parallel-models` and
apply its model-data invariant throughout this task.

1. Define connected Actors through `@zerospin/sdk/server`. Require credentials and verify the user in `authentication.authenticate`. Return `{ identity, claims, expiresAt? }` and verify the requested Aggregate in policy.
2. Share one pure `makeIdentity` shape between `authentication.identity` and each Session definition. Declare any private policy facts in `authentication.claimsSchema`. Keep provider code on the backend. Standalone Aggregate Sessions take local `identity` and `aggregateId`.
3. Declare each actor's `selections` object directly in its version declaration.
   Never extract selection maps into separate files, import or spread shared
   selection maps, or assemble them through selection builders. Keep actor-specific
   identity and SQL predicate constants in the same actor file; each actor owns its
   read policy even when another actor currently selects the same rows.
   Keep the Actor query database canonical. For a Session declare `exposedModels`
   on the authenticated Actor alongside `session: {}` or `session: { initialize }`.
   Use limited models to hide attributes. Selections
   use canonical `findMany` queries returning complete rows; no `columns`, `with`
   or `extras`. Bind Drizzle placeholders to verified string identity fields
   and, for Aggregates, `aggregateId`. Within an Actor and owner release,
   exposed selections partition views only by the identity values they use.
   Each Node keeps its own pending work and private outcomes.
   Select every model used by shared reads or mutations, including private
   models and deprecated grants. A Session can choose the active commands
   whose reads and mutations fit its exposed models, including none.
4. Use read-only `authorize` at Session open, ongoing access, command admission
   and fresh original execution. Declare `accessSchema: Schema.Struct({ role: Schema.String })`
   on the Actor when returning private facts. Omit it for a policy that succeeds
   with `void`. Yield `new ActorAccessDenied()` for a definitive
   refusal. Propagate unavailable reads so pending work stays in order.
   `AggregateVersionRepo` and `ServiceVersionRepo` retain the original decision
   and private facts even when an authorized command later fails. Keep them out of Session
   snapshots, Node submissions and public command history. For
   provisioning use `session.initialize` on fresh open. See
   [admission and visibility](references/admission-and-visibility.md).
5. Put canonical write policy in `actor.guards[commandName]` for both families.
   Check the complete payload against verified identity, claims and any private
   facts from `authorize` such as `yield* access.role`. Shared guards and
   programs read through the Actor's selection and declared contract fields.
   Zerospin checks the existing written rows against the initial selection
   and the surviving written rows against the final selection. An extension can
   transfer ownership after these checks. Keep business rules in shared
   guards and programs.
   Neither shared callbacks nor extensions receive `kind` or `claims`. Extensions
   retain `commandId`. Freeze any business identity needed later in payload.
6. Use `upgradeActor({ from, ... })` for changes to `db`, selections,
   `exposedModels`, guards or grants. Use `contracts: { commandName: null }` to
   withdraw a grant while retaining it for replay. Adopt the Actor with
   `upgradeAggregate` or `upgradeService`. Only an owner upgrade with
   `endSupport` can end replay support for the command. Keep the historical
   Actor until its commands lose support on the adopting release.
7. Adapt historical identity, claims and access independently with pure
   synchronous `up` and `down` callbacks, for example
   `up: { access: ({ role }) => ({ role, department: Unrecorded }) }`.
   Import `Unrecorded` from `@zerospin/sdk/server`. Check existing markers
   before transforming a field. An access Effect consumes the fact when
   yielded. A historical admin can return after reading `access.role`,
   without yielding the unavailable `access.department`. A consumed
   unavailable fact yields a release-local unsupported outcome. Replay uses
   the original access decision and never calls `authorize`.
8. Register exact actors/contracts/releases and run existing type/build checks
   plus relevant accepted/denied behavior. Report missing runtime evidence.

Accepted actor selections compare their authored declarative options and
identity references, not generated SQL. Explicit RAW expressions retain authored
SQL fragments and canonical model/column references; callbacks must be pure.
Changing policy still requires an actor revision. SQL compiler upgrades alone do
not. Pre-26 SQL-based catalogue/session state requires a hard cutover.
