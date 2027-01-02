---
title: Versioning and deployment
description: Keep declarations, browser code, storage, and deployed backend versions coherent during pre-release development.
order: 10
---

## Reuse the owner Chain across releases

An Aggregate instance keeps one `AggregateChain` for its `systemId`,
Aggregate name and Aggregate ID. A Service keeps one `ServiceChain` for its
`systemId` and Service name. Adding a compatible release gives it its own
VersionRepo and VersionChain. Clients still address exact releases.

Suppose Aggregate V9 has materialized through command 8 when V10 enrolls at 10.
With `rebuildFrom`, V10 evaluates commands through 10, waiting for missing
predecessor history. With `branchFrom`, V10 imports resources and inherits
evaluated history through the checkpoint on the **final resource page**.
If that page reports 12, the next position is 13. Starting again at 11
would apply changes already present in the imported resources.
See [version history](/handbook/version-history) for how the Chains publish
and compact history while new commands arrive.

If you are also changing framework versions, check storage compatibility for
that version jump before deploying. [Deployment storage preflight](/guides/develop-and-deploy#inspect-storage-before-a-framework-rollout)

## Version the behavior you author

Models, contracts, actors, aggregate releases, and service releases each have exact version identities. A versioned declaration is an executable agreement about shape, behavior, selection, or policy. It is distinct from the version of an npm package containing the machinery.

Register owner versions explicitly in `makeSystem`. Browser session definitions bind an exact owner version and actor version; command occurrences retain exact contract versions. A backend and browser built from incompatible declarations can disagree on payload, result, or selected resource shape even when a package name still matches.

A Session lock names the owner and Actor releases, Session, selected model and contract versions, identity shape and protected payload bindings. The addressed release validates those facts against its declarations. A changed identity or binding requires a new lock. The lock cannot identify changes to a callback’s behavior. Version changes to policy or programs explicitly. Native codecs validate actual payloads, results and resources.

Keep current-source examples on one workspace revision. These docs do not promise that a registry package with the manifest's version has the same API. The [quickstart](/guides/quickstart) uses workspace dependencies deliberately.

## Add functionality through a new release

Compose a new Aggregate or Service release with the new contract. Grant
ordinary commands to the intended Actor or System entry point. For scheduled
work, grant the contract to its [evaluation hook](/reference/sdk#schedule-commands-from-evaluated-hooks)
and designate that release as dispatcher. Recorded provider work
also needs its exact backend external implementation in that release's
`external` map. Keep the existing releases registered while consumers adopt the
new release.

A frontend adopts the feature by selecting the new exact `aggregateVersion` or
`serviceVersion` in its session definition, with the matching Actor version,
contracts, identity shape and visible models. For example, a feature introduced in Users
release 5 requires a session selecting release 5, or a later release that still
supports the feature. The session binds one exact integer version, not a `>= 5`
range. Sessions bound to release 4 continue to address release 4.

Older registered releases still replay the shared command history. A release
that does not support the new contract should retain a contract-support refusal
for that command and continue replay. Its refusal is local to that release; it
does not undo successful execution in the release that supports the feature.
Introducing a new contract does not require adding it to historical releases or
inventing an upgrade edge from an unrelated contract. Evolving an existing
contract identity does require its actual predecessor lineage and the adapters
needed by the releases that continue supporting that contract.

After validating the candidate, update the intended consumers' exact release
bindings. Deploying a new release leaves existing clients bound to their
original release until they adopt the new one.

Removing a declaration from a candidate keeps the earlier accepted
release available. To withdraw it, keep the declaration in the registry and
wrap it in `retired(release)`. Successful activation closes the marked group
to new application use. SystemRepo finishes admitted work and subscription
delivery in the background.

See [contract-support refusals](/handbook/releases-and-systems#contract-support-refusals)
and the [adoption and retirement sequence](#adopt-and-retire-a-release).

## Upgrade domain declarations explicitly

Upgrading an existing model or contract is mandatory when evolving that
identity. Use its supported upgrade constructor and the actual previous
declaration object. For a contract, calling `makeContract` again under
the same name with a higher version number creates a disconnected declaration,
even when its payload is identical. A contract upgrade records the executable
history edge. A model upgrade instead inherits and patches attribute/index
descriptors; it does not create contract adaptation edges or migrate model rows.

A change to operations, read models, guards, programs, or results still needs a
new version and preserved lineage when the payload is unchanged. Retained
admitted commands keep their original contract versions. Those versions must
remain supported by at least one registered aggregate/service release, directly
or through its actual contract lineage. Keeping a source file or an earlier
accepted SystemSpec does not provide executable support.

Each upgrade creates a new declaration. Import the preceding declaration and name only the changes. The predecessor keeps its own grants, model bindings and selections.

| Factory                                                 | Effect                                                                                                                                                                                                                                        |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `upgradeModel({ from, version, attributes, indexes? })` | Patch descriptors by name and recheck retained indexes.                                                                                                                                                                                       |
| `upgradeContract({ from, version, ... })`               | Record the executable edge. Contracts can supply `up` and `down` adapters.                                                                                                                                                                    |
| `upgradeActor({ from, ... })`                           | Patch exposed models, contracts and selections by key. Omit `version` to advance by one.                                                                                                                                                      |
| `upgradeAggregate` and `upgradeService`                 | Choose exactly one predecessor. `branchFrom` requires matching model names, versions, ownership and publishing Actor names. Use [`rebuildFrom`](/reference/sdk#pin-a-source-and-name-its-models) to change these or switch source Aggregates. |

For example, a Shopping author can grant Wishlist to a new user Actor and choose the release that adopts it. The selection callback receives that Actor's query database.

```ts
export const userWithWishlist = upgradeActor({
  from: userActorV1,
  exposedModels: { wishlist: wishlistV1 },
  contracts: { addToWishlist: addToWishlistV1 },
});
```

```ts
export const userV4 = upgradeAggregate({
  rebuildFrom: userAggregateReleaseV3,
  version: 4,
  models: { wishlist: wishlistV1 },
  actors: {
    user: {
      actor: userWithWishlist,
      selections: db => ({ wishlist: db.findMany(wishlistV1) }),
    },
  },
});
```

Both upgrade paths inherit owned models and apply only the release’s `models` patch. Here, `models.wishlist` gives User V4 ownership of the new model. Adopting the Actor grants `addToWishlist` and requires the release to provide every model the Actor reads, either through ownership or a subscription. Replace selections whose captured dependencies changed.

Omitted keys and empty maps preserve entries. An unknown removal is an error. Contract upgrades patch named operations and failures by key. For example, `failures: { busy: null }` removes only `busy`. When removing an operation, supply a replacement for any authored program. When removing a failure, replace any authored guard and program. Update callbacks that read a removed payload field.

An ordinary contract upgrade inherits an omitted result codec. Declare a new result codec when the domain result changes; a new contract without a result codec returns void completion. Payload conversion callbacks describe a declared version edge, not a catch-all fallback decoder. Keep each authored version in its own file and update all in-scope callers, owner releases, and session bindings together.

A new external request version declares its pure payload and response codec.
If the operation needs a continuation, bind its `continues` to that exact
definition and name it on the backend implementation. For a destination
command, bind `continues` to the exact contract and name the continuation
on `makeCommandOperation`. When replacing a source declaration, give the new
continuation a distinct command name so the release can retain the historical
implementation. See [external work](/handbook/external-work).

### Withdraw an explicit trusted grant

An upgrade inherits the predecessor's explicit grants for omitted keys. Set a
key to `null` to withdraw its explicit grant on the new release.

```ts
const teamV2 = upgradeAggregate({
  branchFrom: teamV1,
  version: 2,
  contracts: { sendMessage: null },
});
```

Here `teamV1.contracts.sendMessage` and the Member Actor's grant reference the
same contract object. Team V2 keeps Member's grant, so Member can still send
messages. Team V1 keeps both grants. An admitted command can still replay on
releases that support its implementation.

To upgrade a command granted by both the release and an Actor, give both the
same new version in the new release or withdraw one grant. An upgrade of only
one grant leaves conflicting contract versions on that release and fails
composition. `upgradeService` uses the same rules.

### Withdraw an Actor grant

Patch the Actor grant with `null` and adopt the upgraded Actor on the release
that should refuse fresh calls. Earlier releases and other Actors keep their
own grants. Commands admitted through the original Actor can still replay
using the receiving Actor's guard, selections and identity bindings. Removing
a Session leaves the Actor's private selections available for replay.

```ts
const reader = upgradeActor({
  from: userV4.actors.user,
  contracts: { addToWishlist: null },
});
const userV5 = upgradeAggregate({
  branchFrom: userV4,
  version: 5,
  actors: { user: reader },
});
```

Set `deprecatedContracts: ['addToWishlist']` on a release to publish planned
retirement while the command remains supported there.

Use `endSupport: ['addToWishlist']` in an owner upgrade to stop replaying the
command. Remove any remaining fresh grants in that same upgrade.

```ts
const userV6 = upgradeAggregate({
  rebuildFrom: userV5,
  version: 6,
  endSupport: ['addToWishlist'],
});
```

Here User V5 already withdrew its last fresh grant. A valid,
authorized command then records an unsupported outcome with zero operations
and advances replay. The upgrade can remove the Actor once no supported
command needs it. Trusted grants and private continuations also retain
replay support until the owner release explicitly ends it.

## Adopt and retire a release

Contract versions and owner release versions are separate. Updating `createUser`
from contract 1 to contract 2 requires an upgrade edge. An owner release that
selects contract 2 is a new composition; it does not replace the registered
release that previously selected contract 1 automatically.

1. Finish the model, ordinary-contract, and external-contract upgrades before
   calling `makeSystem`. Preserve each predecessor and the declarations needed
   to decode retained admitted commands.
2. Add the new release alongside existing releases. Name the Aggregate or
   Service predecessor with `branchFrom` or `rebuildFrom`. Keep existing
   invocation and session bindings until the candidate is ready.
3. Materialize the new release against the retained history and inspect its
   outcomes, progress, and application invariants. Verify ordinary payload adaptation and cross-owner destinations.
   Replay the admitted continuation's frozen input after withdrawing its operation.
   Older registered releases also consume newer admitted commands. When an
   older release continues supporting an evolved contract, provide the required
   reverse adapters, including explicit identity adapters when the payload is
   unchanged. Ordinary `up` and `down` adapters are synchronous. They receive
   `{ payload, identity }` for an Actor command and `{ payload }` for a
   trusted command. Either adapter can return `AdapterRefused` from the SDK
   for valid input outside the destination contract’s supported range. After
   validating the source command, replay records the receiving release’s
   unsupported outcome and advances. Missing adapters, unexpected failures and invalid output
   still stop replay. A new contract absent from that release also records a
   release-local unsupported outcome.
   Do not treat successful SystemSpec acceptance as evidence of this check.
4. Adopt the validated release in the intended exact browser and command
   bindings. Verify original execution and replay on the existing storage.
5. Review retirement separately. Check exact consumers, branch and rebuild
   dependencies, pending invocations and pinned reads. Account for browser
   sessions with unsent commands before withdrawing an executable release.

`makeSystem` checks the declared predecessor graph. Verify retained replay
on the deployment and retirement eligibility before activation. See
[releases and systems](/handbook/releases-and-systems#build-the-system-registry).

## Replace browser bundles before removing an Aggregate release

Suppose browser sessions use V9 and you introduce V10 as another branch from
V8. Existing browser sessions keep their exact V9 Aggregate and Actor releases.
Publish the browser bundle that selects the V10 Aggregate release and its
matching Actor release while V9 is still registered. Verify that the new bundle
loads and connects before removing V9.

Once V9 is removed, an open V9 tab can receive an unavailable-release error.
Refresh the page to load the latest app. If a fresh page still requests V9,
check that the frontend is serving the new bundle and that its session
definition matches the deployed System's releases.

Refreshing does not carry incompatible local-only commands into the new session.
Before removing V9, review admitted commands and retained history separately and
keep the declarations they still require executable.

## Separate framework schema cutovers from domain upgrades

Compare the deployed and candidate framework versions when fixed storage
changes or compatibility is unknown. The pre-release policy requires empty
affected storage unless a supported upgrade path is explicitly approved.
Identify the affected stores before deciding how to proceed.
`SystemRepo.preflightDeployment` checks retained declarations and physical
storage layouts before migrations, ledger or catalog writes, or candidate
activation. Same-version Actor access schema drift is a
`system-spec-version-mismatch`. Version the Actor and adopt it in a new owner
release to change its access schema.

Preflight covers a retained owner that can open its first Chain during rollout.
`SystemRepo` rechecks the reviewed storage and registration facts under its
write guard. If a new Chain appeared during inspection, it reviews the new
physical storage before committing. A refusal leaves the incumbent deployment
and its storage usable.
[Deployment storage preflight](/guides/develop-and-deploy#inspect-storage-before-a-framework-rollout)

Standalone Aggregate storage uses a fixed schema. Version 25 stores
`disposition`, the JSON payload in `result` and the finalization time in
milliseconds in `standaloneCommandOutcomes`. Opening version 24 fails
with `node-storage-reset-required` and leaves the original data intact.
There is no migration between these versions. [Standalone storage](/reference/browser#worker-entry-and-storage)

Connected browser AggregateNode and ServiceNode storage has two upgrade paths.
A change to a selected resource table or the code that materializes its rows
rebuilds that view from a retained checkpoint and history or an authenticated
snapshot. The Node preserves the producer, pending originals and retained
outcomes. With a suitable retained checkpoint, this works offline.

Changes to the durable command representation require an explicit,
transactional forward migration. The Node verifies the stored schema and its
recorded migration history. A migration that requires draining originals waits
for final outcomes and can require connectivity. An unsupported format or an
outstanding command requirement that the current runtime cannot execute leaves
the previous work in place. Pre-baseline runtime-hash databases require an
explicit cutover with the previous compatible runtime. See
[connected storage](/reference/browser#connected-browser-storage-upgrades).

An explicit `zerospin dev --clean` starts a new local backend history under the
same System ID. A connected browser that previously verified the replaced
history can register a fresh producer in a separate storage namespace. The old
SQLite file and tab journals stay with their original history. Ordinary
restarts reuse the current history. Production storage and standalone
`reset()` have separate lifecycles.

## Reboot a System

A **System reboot** establishes an independent, empty Zerospin catalog and
command history, then starts the intended System declarations as initial
releases. Choose it when the existing history in the affected environment is
intentionally disposable. A reboot can use a new `systemId`, or reuse an ID
after the affected catalog and owner storage have been explicitly cleared.
Changing an ID selects another System and leaves the old System's data in place.

Author each initial Aggregate and Service release with the intended models,
contracts, Actors and external implementations. Bind sessions, System
API callers and command destinations to the new System and its
exact release versions. Seed the fresh System and use commands for subsequent
model changes. Starting at version 1 is appropriate for a new history. Retained
history requires the original declarations and their evolution paths.

Identify backend stores, browser Nodes and pending commands, and any external
objects or provider records separately. Decide what to preserve or reset for
each affected environment. Local backend cleanup affects backend storage.
Browser and external storage have separate lifecycles, and a reset requires
explicit authorization. Verify retained-history compatibility separately from
fresh-state tests. See
[local cleanup](/guides/develop-and-deploy#clean-disposable-local-storage) and
[deployment preflight](/guides/develop-and-deploy#inspect-storage-before-a-framework-rollout).

## Run the authored config

Export `makeConfig({ system, systemId })` from `zerospin.config.ts`. The CLI loads that config and discovers release modules from named imports in the System declaration module. It compiles the complete portable SystemSpec, then generates an entrypoint and Wrangler configuration for each release that needs a new executable.

- `zerospin dev` pins the authored SystemSpec at startup and checks it against local history before serving. Reloads continue while its hash matches. When the hash changes, finish editing the declarations and restart `zerospin dev` to check the new spec.
- `zerospin studio` opens the local Declaration Board from that config, without an API connection or secret key.
- `zerospin seed <file>` runs the named `seeds` Effect program through the typed administrative API; the program checks each command outcome and owns sequential order.
- Run `zerospin deploy` from your laptop to verify and promote a staged
  candidate. The CLI reports **Live** after the System initializes.

Use the [CLI reference](/reference/cli) for options, environment variables, and the meaning of a successful command. Serving the frontend alone does not prove the backend is ready.

## Verify the entire consumer boundary

Before a rollout, check declarations and the consumer browser bundle together, then check authoritative execution and any provider continuation. A browser query rendering correctly does not prove an ownership guard or checkout finalized successfully.

For repository work, use existing Nx targets and example checks.

Keep provider secret keys server-side; only the API URL and publishable key belong in browser configuration. Deploy matching backend and frontend source, verify readiness, and observe domain finalization/error events. The [development and deployment guide](/guides/develop-and-deploy) supplies the runnable sequence.
