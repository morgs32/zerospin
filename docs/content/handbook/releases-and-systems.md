---
title: Releases and systems
description: Wire exact model, contract, actor declarations and session definitions into a deployable application system.
order: 6
---

## Releases compose executable declarations

An aggregate release is the authored combination of models, contracts and Actors for one aggregate version. A service release is the corresponding combination for one service version. Neither is a live connection or a package release.

Choose distinct names for Aggregates and Services in a System. For example, once a
System instance accepts an Aggregate named `inventory`, it reserves `inventory`
for Aggregate releases for the lifetime of that instance, including after release
retirement.

Declaration constructors capture native codecs, callbacks and references.
`makeSystem` validates the assembled declarations. Treat them as readonly.
`makeSystemSpec({ system })` compiles portable metadata. Native codecs
continue to validate values because portable schemas cannot capture arbitrary
executable predicates.

An executable release keeps ownership in `models` and the publisher declarations
in [`subscriptions`](/reference/sdk#pin-a-source-and-name-its-models).
For example, Users owns `address` and `emailCheck`. Users reads Team invitations
through the exact Actor it pinned on Team release 2.

```ts
const source = usersV1.subscriptions.invitationPublisher;
const { teamInvitation } = source.actor.exposedModels;
const db = sdk.makeQueryDbVersion(usersV1);
const offer = db.findFirst(teamInvitation, {
  where: sdk.whereSource(teamInvitation, { aggregateId: 'red', id: 'inv_offer' }),
});
```

Both `makeQueryDbVersion` and `makeResourceDbConfig` derive the visible models
from these two declarations. An Actor's database describes what the Actor reads.
To give an upgraded release ownership of a new model, add it to the
[release's `models` patch](/handbook/versioning-and-deployment#upgrade-domain-declarations-explicitly).

An Aggregate or Service release exposes explicit trusted grants in `release.contracts`.
Each Actor keeps its own grants in `actor.contracts`. When a release and an Actor
both grant a command, use the same canonical contract object in both maps.
Composition rejects conflicting objects or versions under one command name.

Execution derives its inventory from those declarations, Agent-only registrations,
external implementations, private continuations
and supported history. A named command operation or external implementation
that declares a private continuation registers it implicitly. Only that exact
recorded operation can issue the continuation. Each fresh command needs its
applicable grant for the exact version on the addressed release. Replay uses the execution inventory to
decode and adapt admitted commands across releases.

In both `ReleaseSpec` and `SystemSpec`, each owner release entry serializes
explicit trusted grants as `trustedContracts` and executable versions as
`contracts`. Both maps use command names and version numbers. The `ReleaseSpec`
top-level `contracts` and the `SystemSpec` owner-level `contractVersions` contain
the command definitions and their codec metadata. An isolated owner build
validates its native declaration against the accepted release facts.

Each entry in `subscriptions` has its own `contracts` map containing
`startSubscription`, `applySubscriptionDelta` and `endSubscription` at version 1.
These contracts use that subscription’s exact publisher, Actor and models.
Only the framework can issue [subscription updates](/handbook/system-runtime#deliver-an-actor-selection).
The private contracts stay outside the release and Actor command grants.

Use the vocabulary consistently:

| Field or value                 | Meaning                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| `aggregateRelease`             | The complete authored aggregate composition                        |
| `aggregateVersion`             | An exact positive integer aggregate version, such as `1`           |
| `serviceRelease`               | The complete authored service composition                          |
| `serviceVersion`               | An exact positive integer service version                          |
| `actorName` and `actorVersion` | The capability's exact authored identity                           |
| `contractName`                 | A registry key identifying the contract you call                   |
| `contractVersion`              | The exact command schema/program version retained with the command |
| `sessionDefinition`            | Browser-safe identity, selected versions, models and contracts     |
| `systemName`                   | The authored system name                                           |
| `systemId`                     | The deployed system's durable identity                             |

Each named declaration has its own positive safe integer version. Start at `1`
and increment when that declaration changes; unchanged models and contracts
keep their version inside a newer owner release. npm package SemVer and
Cloudflare deployment identities remain separate.

A frontend session selects the same canonical ordinary contract exposed by its
backend Actor. The owner derives that contract's inventory entry from the Actor
grant. Declare ordinary commands for trusted SystemApi calls and recorded
destinations in the owner release’s `contracts` map. The execution inventory
also includes Actor grants and replay-only
implementations. Register external implementations under
`external`. A [scheduled command](#register-agents) needs both the owner's
Agent-only implementation and the Agent's schedule. The destination declaration
supplies the grant for a recorded command.

## Recommended file structure

Keep the System declaration under `src/zerospin/` alongside the releases it
registers. Team Chatroom uses this layout:

```text
zerospin.config.ts
src/zerospin/
  system.ts
  teamV1.ts
  teamV2.ts
  userV1.ts
  usersV1.ts
```

In `system.ts`, import the release values and export
`const system = makeSystem({ ... })`. Team Chatroom registers Team Aggregate
versions 1 and 2, User Aggregate version 1 and Users Service version 1.
The [invitation subscription](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection)
connects Team version 2 to Users version 1.

In the root `zerospin.config.ts`, import `system` and pass it to `makeConfig`
alongside the deployment's `systemId` and Wrangler bindings. Import each
registered Aggregate, Service, and Agent release by name in `system.ts`.
The CLI matches the registered objects to those imports to find their module
paths and export names. Each Agent import identifies one release bound to a
specific version of its owner.

## Build the system registry

Use lowercase ASCII letters and digits for System, Aggregate, Service and Agent names. Separate words with a single hyphen, as in `purchase-history`. These names appear verbatim in hosted Worker addresses.

A system registers owner releases under their names and exact integer versions.

```ts title="src/system.ts"
import { makeSystem } from '@zerospin/sdk/server';
import { aggregateRelease } from './gameAggregateReleaseV1';

export const system = makeSystem({
  name: 'tic-tac-toe',
  aggregates: { game: { releases: { 1: aggregateRelease } } },
});
```

For each Aggregate release after the first, declare `branchFrom` or
`rebuildFrom` and keep the named predecessor registered. An Aggregate branch
must bind the same model names and versions as its predecessor. For each
Aggregate instance, the final predecessor resource page determines the branch
point. If V1 executes command 247 during import, a checkpoint of 247 gives V2
V1’s `outcome` for that command. With a checkpoint of 246, V2 evaluates 247
itself. Use `rebuildFrom` when the Aggregate changes model names or versions.
The rebuild evaluates the predecessor’s commands through the admitted position
at enrollment. Add a Service through
`services: { marketplace: { releases: { 1: serviceRelease } } }`.
A later Service release names `branchFrom` or `rebuildFrom`. A Service using
`branchFrom` must bind exactly the same model names and versions as its
predecessor. It inherits that release’s current resources and evaluated history
through the same checkpoint, then evaluates subsequent admitted commands with
its own contracts. Use `rebuildFrom` to change the model bindings. Registry keys must
match release names and versions.

Branch checks cover every locally visible model. Changing a subscribed model's
version, its publishing Actor name or its ownership requires a rebuild.
A Service also needs a rebuild to change the source Aggregate. A new pin on
the same source can branch when those bindings stay the same.
[Owner Chain reuse and handoff](/handbook/versioning-and-deployment#reuse-the-owner-chain-across-releases)

`makeSystem` validates registry consistency, contract wiring, actor declarations,
model ownership and Agent bindings. Finish all contract upgrades before calling
it. Successful composition finalizes every reachable `previous`/`next` node.
You can reuse completed lineage across Systems. Plan later upgrades before
composing a System that uses those declarations.

Sessions address their exact registered release. If an older release lacks a
new contract, replay advances with a local refusal and applies none of that
command's operations. Before omitting a release, check predecessor references,
historical contract lineage, exact consumer bindings and pending work.
[Upgrade and retirement sequence](/handbook/versioning-and-deployment#adopt-and-retire-a-release)

Keep one version per declaration file. Import model and contract versions directly at their use sites. Avoid a convenience file that spreads every model and contract into every release: it hides ownership and broadens capabilities accidentally.

Retained releases replay commands using their own declarations and keep their
own results. New functionality belongs in a new release; consumers adopt it by
selecting that exact release. See
[adding functionality](/handbook/versioning-and-deployment#add-functionality-through-a-new-release).

### Register Agents

Put each [Agent release](/reference/sdk#agent-command-schedules) in its
owner’s `agents` map alongside `releases`. The key must match `agentName`.
For example, a Promotion Service can schedule reservation expiry.

```ts
export const system = makeSystem({
  name: 'shopping',
  aggregates: {},
  services: {
    promotion: {
      releases: { 1: promotionServiceReleaseV1 },
      agents: { reservations: reservationsAgentV1 },
    },
  },
});
```

`makeSystem` checks that each schedule points to the exact registered model
and Agent-only contract in `release.scheduled` on the named owner version.
The schedule grants that Agent permission to submit the command. Its fields control the
deadline calculation. They grant no writes and do not limit the owner
contract’s independent reads or operations.

Replace the entry with a higher `agentVersion` when behavior changes, even
if the owner release stays the same. Removing an entry retires the Agent.
Restoring the behavior later requires a higher version.
See [initialization and activation](/handbook/checkpointed-agent-initialization).

## Contract-support refusals

Use `aggregate-contract-unsupported` and `service-contract-unsupported` as the
consistent public codes when an executing release does not support a command's
contract. The same codes apply when a private continuation is unsupported on
the receiving release, an adapter explicitly refuses a valid down-conversion
or evaluation consumes an `Unrecorded` fact. Describe administrative, external
and lineage support failures in the diagnostic message.

For a valid admitted command whose source declaration and input have been
verified, absence from another release is an expected release-local refusal.
That release must retain its failed `outcome` and continue replay. It must not
retry the unsupported command indefinitely, repeat the provider request, or
change the original supporting release's `outcome`. Missing or invalid source
history, invalid authority, malformed input and invalid adapter results stop
the receiving release at the previous checkpoint.

Withdrawing an operation leaves its continuation available for replay.
`AggregateVersionRepo` and `ServiceVersionRepo` evaluate the admitted
continuation from its frozen input at its own position. The receiving
release can reach a different `outcome`. Invalid input or provenance stops
progress.

Administrative invocation authority remains a separate check: having a contract
in a release does not grant its System or Actor entry point.

## Accept the complete SystemSpec

`makeSystemSpec({ system })` compiles a portable JSON snapshot with a flat
`.hash`. Each Aggregate/Service owner retains complete canonical definitions once in
`modelVersions`, `contractVersions`, `actorVersions` and `agentVersions`, keyed
by declaration name and exact version. Both owner families retain every registered
release in `releases`. Release `models`, `contracts` and `actors` bind numeric
versions from those registries. For a System command, the Chain reads that
release’s `trustedContracts` in the accepted SystemSpec and checks the exact
command version. The `release.external` map
pins external contracts. A continuation's `continues` records the source operation kind, contract name, version and input schemas. The compiler derives each Agent installation's owner and
Agent versions from the single release in the owner's `agents` map.
Each entry in `agentVersions` includes `ownerReleaseVersion` and the
`commandSchedules` that grant specific contract versions. Each schedule
records its model name, version and fields. The executable `dueAt` function
stays in the Agent release. Mutation metadata carries `{ modelName, version }`.
Each Actor version keeps its own `exposedModels` so a limited projection
can expose fewer fields. It also serializes `accessSchema` when declared,
including on Actors without pinned reads. SystemSpec retains the declaration.
The access values belong to original execution history.

Each portable release lists all locally visible models, including the models
exposed through its subscriptions. For example, the Users release binds
`address`, `emailCheck` and `teamInvitation`. Its isolated `ReleaseSpec` includes
the definitions of all three so the hosted release can run independently.
The compiler also collects models from mutation operations throughout reachable
contract lineage. Historical
source, intermediate and descendant Contract codecs are included automatically,
without another authored registry. It rejects conflicting definitions under one
owner-local version identity. Receiving boundaries validate registry identities,
model references, release bindings and grants. For each subscription, they also
check that the private contracts' encoded operation schemas describe the exact
subscribed models and their allowed create, update and delete operations.
Historical metadata provides coverage; fresh commands still require the
addressed release's exact grant.

SystemRepo retains the complete accepted snapshot and owner pins. It compares
each supplied identity with prior snapshots, including releases omitted from
an intervening deployment. The hash excludes its own field and executable
callback bodies. An accepted snapshot proves declaration compatibility.
Activation, initialization and successful replay each need their own checks.
See [how the catalog commits](/handbook/system-runtime#what-the-catalog-commits).

## Supply backend dependencies

Supply Effect services required by Actor guards, authorization, or external requests through `layer` on `makeAggregate` or `makeService`. Releases with no application requirements can omit it. Tic Tac Toe's Game releases set `layer: deterministicComputerMove`. Shopping's Marketplace Service release uses [`ShoppingProvidersLive`](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/ShoppingProvidersLive.ts) for payment and shipping.

The server acquires the Layer lazily for each release. Releases can bind different implementations of the same service. The Layer is executable configuration and is excluded from the portable SystemSpec.

Export `makeConfig({ system, systemId })` from `zerospin.config.ts`. Use a stable system ID for your environment. Changing the ID selects a different durable system. For local development and deployment, [declare each release source](/guides/develop-and-deploy#define-the-project-configuration) alongside the default export.

Browser session Layers are supplied separately and contain browser-safe services such as `ZerospinApiUrl`, `PublishableKey`, and failure notification presentation.

## Give the browser a session definition

A pure session definition contains the owner name/version, actor name/version, its visible models and canonical contracts, and the declared identity shape. The application worker registers that pure definition with its execution dependencies. Concrete browser constructors and managed React hooks receive the pure definition, application layer and transport inputs separately. `SessionProvider` publishes a managed handle; `SessionReady` and `useSession(definition)` select that same declaration directly. `useMockAggregateSession` and `useMockServiceSession` use the same definitions and consumers with explicit local identity and seed resources. Definition construction opens no resources; each concrete constructor creates a cold live facade whose owner controls startup and disposal.

The browser module imports shared declarations from `@zerospin/sdk`, Session APIs from `@zerospin/browser`, and React bindings from `@zerospin/react`. Executable release authoring belongs in `@zerospin/sdk/server`, which does not resolve in a plain Vite browser build. Importing the backend system or `zerospin.config.ts` into a client component crosses that boundary and can expose server dependencies or fail the build.

Continue with [sessions and synchronization](/handbook/sessions-and-synchronization), and use the [SDK reference](/reference/sdk) when wiring a new release.
