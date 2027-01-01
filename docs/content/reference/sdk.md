---
title: SDK authoring reference
description: The shared SDK and server exports, grouped by the application task they support and their execution boundary.
order: 1
---

## Import boundary

```ts
import * as sdk from '@zerospin/sdk';
```

Use [`@zerospin/sdk`](/reference/browser#browser-sdk) to share model and contract declarations, identity and command helpers, and inference types across browser and backend code. Import executable Actor, Aggregate, Service, Agent and System authoring, configuration, contract extensions and external implementations from `@zerospin/sdk/server`. That entry resolves in Node and workerd. When [packaging an iPhone System](/reference/cli#package-an-iphone-system), the CLI enables the `zerospin-native` export condition to bundle these declarations for JavaScriptCore. A plain Vite browser build rejects the entry even through an application re-export. A browser Session can still use `import type { system }` to infer its types from a backend module. React bindings live in `@zerospin/react`.

This reference follows the [shared barrel](https://github.com/morgs32/zerospin/blob/main/packages/sdk/src/index.ts) and [server barrel](https://github.com/morgs32/zerospin/blob/main/packages/sdk/src/server/index.ts) and current unreleased workspace source. Use matching workspace packages rather than assuming a registry version has these APIs. A declaration factory normally runs at module evaluation; an Effect is a description of work to run later; canonical operation definitions expose codecs and lazy constructors, named program methods record deferred descriptions, and programs return only their domain result.

## Declaration constructors

Call each factory directly with one named object. Pass the stable definition to `makeModel`, `makeContract`, `makeActor`, `makeAggregate` or `makeService`. Use `from` for an Actor, model or contract upgrade. For an owner release, pass exactly one of `branchFrom` or `rebuildFrom`. See [declaration upgrades](/handbook/versioning-and-deployment#upgrade-domain-declarations-explicitly).

## Model and query authoring

| Export               | Inputs                                              | Result and use                                                                                              |
| -------------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `defineModel`        | `{ name, abbreviation }`                            | Stable model identity for a version declaration                                                             |
| `makeModel`          | `{ definition, version, attributes, indexes, ... }` | Executable exact model with codecs, table, and resource shape; framework metadata is supplied automatically |
| `makeLimitedModel`   | `{ definition, version, attributes, indexes }`      | Browser-safe exposed attributes with canonical identity/version and framework fields                        |
| `upgradeModel`       | `{ from, version, attributes, indexes? }`           | New model declaration; patch entries replace/add descriptors and `null` removes an existing attribute       |
| `primitives`         | Primitive-specific options                          | Descriptors for model attributes and contract payload fields                                                |
| `makeQueryDbVersion` | `{ models, subscriptions? }`                        | Describes typed administrative reads and whole-row Actor projections                                        |
| `db.findMany`        | Registered model declaration, options?              | Describes a list read. Whole-row reads can also declare an Actor projection.                                |
| `db.findFirst`       | Registered model declaration, options?              | Describes a read of the first matching row, with `undefined` for an empty result.                           |
| `makeId`             | Model declaration                                   | Effect returning a prefixed resource ID; requires `CuidFactory`                                             |
| `makeIdSchema`       | Model definition with `abbreviation`                | Effect Schema codec validating prefixed resource IDs; preserves the literal prefix type                     |
| `prefixId`           | Model declaration, unprefixed suffix                | Synchronous typed prefixed ID; throws if the suffix already has the same prefix                             |
| `CuidFactory`        | Layer/service dependency                            | ID factory used by `makeId` and generated execution work                                                    |
| `NanoIdFactory`      | Built-in Layer/service dependency                   | Nano ID generation support supplied by backend config                                                       |

`primitives` exposes `text`, `integer`, `number`, `boolean`, `date`, `enum`, `json`, `foreignKey`, `ref`, `self`, `cursor`, and `primaryKey`. Common scalar options include `nullable`, `unique`, and `defaultValue` where that primitive supports them. `enum` supplies `values`; `json` supplies its Effect `schema`; `foreignKey` supplies an `abbreviation`. Model fields already have a primary key supplied by the framework.

`ref({ table, relation, inverse, ... })` establishes a typed table relation. Shopping uses `table: cartV1.table` for cart items. A plain `foreignKey({ abbreviation })` describes an ID-shaped value without declaring that relation. See [models and IDs](/handbook/models-and-ids) and [primitive declarations](https://github.com/morgs32/zerospin/blob/main/packages/shapes/src/primitives.ts) for complete options.

## Owner and actor authoring

| Export                                        | Inputs                                                                                                                                               | Result and failure boundary                                                                                                                           |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAggregate` / `defineService`           | `{ name }`                                                                                                                                           | Stable owner definition; invalid declaration input throws                                                                                             |
| `makeAggregate`                               | `{ definition, version, models?, subscriptions?, actors, contracts?, external?, layer? }`                                                            | Exact Aggregate release with declared contracts and invocation grants                                                                                 |
| `makeService`                                 | `{ definition, version, models, subscriptions?, actors?, contracts?, external?, layer? }`                                                            | Service release with owned models, optional read-only subscriptions and explicit invocation grants                                                    |
| `defineAggregateActor` / `defineServiceActor` | `{ name }`                                                                                                                                           | Stable actor definition                                                                                                                               |
| `makeIdentity`                                | At least one required field                                                                                                                          | Share these pure fields between contracts, Actors and browser Session definitions.                                                                    |
| `makeActor`                                   | `{ definition, version, db, selections, exposedModels?, subscribable?, contracts?, authentication?, aggregateApis?, authorize?, guards?, session? }` | Declare an authenticated Actor or a [background selection](#actor-subscriptions).                                                                     |
| `upgradeActor`                                | `{ from, version?, exposedModels?, subscribable?, session?, contracts?, selections?, guards?, up?, down?, ... }`                                     | Patch maps by name. The default version is the previous version plus one.                                                                             |
| `upgradeAggregate` / `upgradeService`         | `{ branchFrom, version, ... }` or `{ rebuildFrom, version, ... }`                                                                                    | Inherit the predecessor's definition and patch the release. An Actor entry can supply the Actor directly or `{ actor, selections: db => ({ ... }) }`. |
| `makeGuard`                                   | `{ models, payload: Schema, failures?, program }`                                                                                                    | Reusable Effect check taking `{ db, payload }` that scopes its read capability to the declared models                                                 |

For keyed upgrades, omit an entry to keep it, supply its value to add or replace it, or use `null` to remove it. `release.contracts` contains explicit trusted grants. Both owner upgrade factories patch those grants by name. Use `contracts: { sendMessage: null }` to withdraw that [release grant](/handbook/versioning-and-deployment#withdraw-an-explicit-trusted-grant).

Patch an [Actor grant](/handbook/versioning-and-deployment#withdraw-an-actor-grant) with `null` to close fresh calls on adopting releases. The Actor's historical grant remains available for replay while the owner release supports the command. Set `deprecatedContracts` to publish planned retirement for a release. Set `endSupport` on an owner upgrade to end replay support for the named contracts.

Declare ordinary trusted `SystemApi` commands in the owner release’s `contracts` map. The addressed command method accepts the complete payload and the Chain retains System provenance.

On authenticated Actors, declare `authentication.identity`, `credentialsSchema`, optional `claimsSchema` and `authenticate`. The result contains `{ identity, claims, expiresAt? }`. Use the same pure identity shape in each Session, including read-only Sessions. Both Session factories derive the client schema from that shape and reject a caller-supplied `claimsSchema`. A protected payload field takes its value from the one identity field with the same reference.

Omit `session` and `exposedModels` for direct-only grants. For a Session declare `exposedModels` on the authenticated Actor alongside `session: {}` or `session: { initialize }`. A Session can select zero or more active commands whose projected reads and exact mutations fit its selected models. Its lock identifies the owner, Actor, contracts, identity and protected bindings. Keep policies on the server.

Both families use [`authorize`](/handbook/actors-and-authorization#check-ongoing-actor-access)
with read-only `db`, verified `identity` and `claims`, and `aggregateApis`.
Aggregate policies also receive `aggregateId`. Succeed with `void` or declare
`accessSchema: Schema.Struct({ role: Schema.String })` on the Actor and return
matching private facts. An Actor guard reads each declared field as an Effect,
for example `yield* access.role`. See [historical adapters](#historical-adapters)
for unavailable historical values. Shared contracts and extensions receive
neither `origin` nor `claims`. Extensions retain `commandId`. Yield `new ActorAccessDenied()` from `@zerospin/sdk/server` for a definitive
denial. Other failures withhold the operation for retry. Declare named Aggregate
releases in `aggregateApis` beside the policy to infer their read methods, inputs
and results. `upgradeActor` inherits the access schema, policy and pins together. When
replacing the policy, declare the pins it needs.

`upgradeActor` keeps omitted `authorize`, `session.initialize` and guard
callbacks when the upgraded identity and claims still supply their inputs.
For example, keeping the same `modelId` prefix preserves the identity field.
If you change the prefix or remove a required claim, replace the affected
callbacks. You can also remove a guard or the entire Session with `null`.

Selections can bind declared string identity fields with Drizzle placeholders. An Aggregate Actor can also use `sql.placeholder('aggregateId')`. Declare a selection for each shared read and mutation, including private models and deprecated grants. Use `db.findMany(model)` for all rows.

Do not read “selection” as write authorization. Exposing a cart query does not grant permission to mutate any cart ID. See [actors and authorization](/handbook/actors-and-authorization), [the aggregate actor](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/actors/userActorV1.ts).

When creating an owner release, pass Agent-only implementations in `contracts`.
`makeAggregate` and `makeService` put them in `release.scheduled`. An owner
upgrade inherits these registrations. Use the `scheduled` patch to add or
replace a registration or set an existing key to `null` to remove it.
The `contracts` patch applies only to explicit trusted grants. The matching
Agent schedule supplies the grant for the Agent-only command.

Place provider implementations in `external`. The operation registers its
private continuation implicitly. Session definitions and locks contain the
selected Actor capabilities.

## Schedule commands from evaluated hooks

An Aggregate or Service release can declare `onEvaluatedCommand` and
`scheduledContracts`. An Actor can declare the same grant for its authorized
evaluation hook. Map each granted contract name to the exact implementation
the hook can schedule. The owner hook reads the release's models in `db`
after the evaluation's operations have applied. The Actor hook reads its
own authorized view.

- `scheduleCommand(contract, { key, at, payload })` requires a nonempty key,
  an absolute Unix deadline in integer milliseconds, and the payload shape of
  the granted contract. A later evaluation can replace that pending key.
- `cancelScheduledCommand(key)` removes the pending key in the same
  transaction as the observer's rows and checkpoint.
- Set `scheduleDispatcher` to one registered release version on a
  `makeSystem` Aggregate or Service entry. That release may offer due work
  from its owner and Actor hooks.

Use keys that distinguish jobs across all hooks within an Aggregate instance
or Service. See [scheduling from an evaluation](/handbook/actors-and-authorization#schedule-a-command-from-an-evaluation)
for a Member digest and the rules for dispatcher changes.

## Actor subscriptions

A subscription gives one release read-only access to every model exposed by a [background Actor](/handbook/actors-and-authorization#publish-to-other-releases) in the same System. Set `subscribable: true` on the publishing Actor in `server.makeActor` for either direction. You can also opt in with `server.upgradeActor`. Later Actor versions inherit the opt-in.

Choose a name other than `system`. Declare at least one `exposedModels` entry and a whole-row `db.findMany` selection for each exposed model. Omit `authentication`, `authorize`, `accessSchema`, `aggregateApis`, `session`, guards and active or deprecated command grants.

**Aggregate to Service.** Use the exact Aggregate model object in both `db` and `exposedModels`. You can filter which rows the Actor selects. Substituting a `makeLimitedModel` projection or a separately constructed copy of the original model fails `makeSystem` validation.

In [Team Chatroom](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection), Team release 2 registers `invitationPublisherV1` as `actors.invitationPublisher`. Users release 1 subscribes to every instance of that Team release through `server.makeService`.

```ts
subscriptions: {
  invitationPublisher: { aggregate: team, version: 2, actor: invitationPublisherV1 },
},
```

**Service to Aggregate.** A Service publisher can use `makeLimitedModel` to expose fewer fields and `sql.placeholder('aggregateId')` to select rows for the verified subscribing Aggregate instance. For example, [Organization](/handbook/aggregates-and-services#subscribe-to-a-service-selection) declares this entry in `server.makeAggregate`.

```ts
subscriptions: {
  memberProfilePublisher: { service: users, version: 1, actor: memberProfilePublisherV1 },
},
```

An Aggregate reads the Service’s selected rows with their original IDs and can filter directly by `id`. If the Actor exposes a limited declaration, import that exact declaration. Use its canonical model name in the consuming Actor, contract and Aggregate Session. List these models under `serviceModels` in `makeAggregateSessionDefinition`. A contract that reads only `username` declares `profile: { model: profile, fields: ['username'] }` and calls `yield* db.findFirst(profile, { where: { id: { eq: profileId } } })`.

### Pin a source and name its models

Key each entry in `subscriptions` by the publishing Actor’s exact name. Pass the definition from `defineAggregate` or `defineService` and the standalone Actor declaration. `version` pins the source owner release. `makeSystem` requires that exact definition and Actor object on the registered release. A newer source release does not change the pin.

Read the source from the consuming release. For example, `organization.subscriptions.memberProfilePublisher` retains the Users definition, release version and Actor even after a shallow copy or an upgrade that leaves the subscription unchanged.

```ts
const source = organization.subscriptions.memberProfilePublisher;
const profile = source.actor.exposedModels.profile;
```

Replay checks the source that supplied the rows. A different publisher exposing the same model shape cannot supply updates for that subscription.

`makeAggregate` and `makeService` reject aliases and duplicate model names. One release cannot subscribe to two Actors with the same name or receive the same model name from two publishers. The executable release keeps only owned declarations in `release.models`. A publishing Actor can expose only models its release owns.

Pass the release to `sdk.makeQueryDbVersion(release)` to query both owned and subscribed models. A plain object with the same `models` and `subscriptions` works too. The portable `ReleaseSpec` lists every locally available model and version so a hosted release can run independently.

An owned field can use `sdk.modelId({ model: teamInvitation })` to store an invitation ID. Keep the Team ID alongside it. A `modelRef` from an owned model to a subscribed one is invalid because the publisher can remove a row from the selection at any time.

Only [framework delivery](/handbook/system-runtime#deliver-an-actor-selection) can write subscribed rows. The consumer cannot grant mutations on them, even through a different declaration with the same name. The framework reserves `startSubscription`, `applySubscriptionDelta` and `endSubscription` for the private contracts on each subscription.

Use `upgradeService` or `upgradeAggregate` to patch `subscriptions` by Actor name. Omit a key to keep its source, replace the entry to change its pin or set it to `null` to remove it. In either direction, use `rebuildFrom` to add, remove or change the version of a subscribed model, switch between owned and subscribed rows, or move a model to a different publishing Actor name. A Service also needs `rebuildFrom` to change the source Aggregate. A branch copies existing rows, including any that the new source cannot clear.

### Read an Aggregate subscription

Import `teamInvitationV1` from the shared model module in contracts, Actors, queries and Sessions. Keep executable release and Actor declarations out of the browser. The [Users Session](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/src/zerospin/usersSession.ts) lists Aggregate subscriptions in `aggregateModels` so it can distinguish rows from different Teams offline.

```ts title="src/zerospin/usersSession.ts"
import { makeServiceSessionDefinition } from '@zerospin/browser';

import { refreshInvitationsV1 } from './contracts/refreshInvitationsV1.ts';
import { memberIdentity } from './memberIdentity.ts';
import { addressV1 } from './models/addressV1.ts';
import { emailCheckV1 } from './models/emailCheckV1.ts';
import { teamInvitationV1 } from './models/teamInvitationV1.ts';

export const usersSession = makeServiceSessionDefinition({
  identity: memberIdentity,
  systemName: 'team-chatroom',
  serviceName: 'users',
  serviceVersion: 1,
  actorName: 'account',
  actorVersion: 1,
  sessionName: 'users',
  models: { address: addressV1, emailCheck: emailCheckV1 },
  aggregateModels: { teamInvitation: teamInvitationV1 },
  contracts: { refreshInvitations: refreshInvitationsV1 },
});
```

A full Service or Session query returns each match as `{ aggregateId, resource }`. The resource retains the original `id`, `modelName`, `version`, timestamps and attributes. Two Teams can both issue `inv_offer`. To read one offer, supply both its Team ID and its original ID with `sdk.whereSource(teamInvitationV1, { aggregateId, id })`. A plain `id` filter is rejected.

With explicit `columns`, the query returns a flat projection. Selecting `id` gives the original ID. Keep the Team ID alongside it if you need to route a response.

This [System harness](/guides/test-authored-behavior#execute-a-command-and-query-its-owner) example uses `setup` and `invite` from [Team Chatroom’s invitation tests](https://github.com/morgs32/zerospin/blob/main/examples/team-chatroom/tests/invitations.spec.ts). It reads the complete Users subscription. The [browser inbox](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection) sees only the rows selected by `account@1`.

```ts title="tests/invitations.spec.ts"
import { assert, expect, it } from '@effect/vitest';
import * as sdk from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { teamInvitationV1 } from '../src/zerospin/models/teamInvitationV1.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';

it.effect('reads the original invitation and a projected status', () =>
  Effect.gen(function* () {
    const { push, flush, systemApi } = yield* setup;
    yield* push(invite);
    yield* flush();

    const db = sdk.makeQueryDbVersion(usersV1);
    const users = { serviceName: usersV1.name, serviceVersion: usersV1.version };
    const [offer] = yield* systemApi.executeServiceQuery({
      ...users,
      query: db.findMany(teamInvitationV1),
    });
    assert.isDefined(offer);
    expect(offer.aggregateId).toBe('red');
    expect(offer.resource.id).toBe('inv_offer');
    expect(offer.resource.requestedByUserId).toBe('alice');

    const projected = yield* systemApi.executeServiceQuery({
      ...users,
      query: db.findFirst(teamInvitationV1, {
        where: sdk.whereSource(teamInvitationV1, {
          aggregateId: offer.aggregateId,
          id: offer.resource.id,
        }),
        columns: { id: true, status: true },
      }),
    });
    expect(projected).toEqual({ id: 'inv_offer', status: 'pending' });
  }),
);
```

[Contract reads](#contract-authoring) are also projections. For a contract that declares `fields: ['status', 'expiresAt']` on `teamInvitation`, use `sdk.whereSource(teamInvitationV1, { aggregateId: teamId, id: invitationId })`. Even without `columns`, the result is a flat row with `id` and those two fields. Read the status as `offer.status`.

## Agent command schedules

Use `server.makeAggregateAgentRelease` with `aggregateName` and `aggregateVersion`,
or `server.makeServiceAgentRelease` with `serviceName` and `serviceVersion`.
Both require `agentName`, `agentVersion` and a nonempty `commandSchedules` map.

```ts
import * as server from '@zerospin/sdk/server';
export const reservationsAgentV1 = server.makeServiceAgentRelease({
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

Each key must equal `contract.commandName`. Import the exact
[Agent-only contract](/handbook/contracts-and-operations#agent-only-contracts)
and model objects registered on the bound owner release. The model must match the
contract’s resource name and abbreviation. Each Agent can schedule a contract
once. Other Agents can schedule the same contract independently.

`dueAt({ row })` receives only `id` and that schedule’s declared fields. Return
an absolute millisecond timestamp as a safe integer or `null` synchronously.
Use a deterministic calculation. The callback has no database access.
[Register the Agent](/handbook/releases-and-systems#register-agents) to grant
that exact contract version. The owner decides whether the work still applies
when it executes the command.

The payload is `{ resourceId, dueAt }`. The same payload
can recur at a different `pushIndex`. Keep the owner contract’s reads and
operations explicit. The schedule’s `fields` only control what the Agent
projects and passes to this callback. If a deadline depends on another row,
[maintain it in the owner program](/guides/server-and-external-work#schedule-a-reminder).
See [deadline changes](/handbook/checkpointed-agent-initialization#keep-deadlines-in-sync)
for cancellation and rearming.

## Contract authoring

| Export                                                              | Inputs                                                                                                             | Result and use                                                                                                                                 |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAggregateContract` / `defineServiceContract`                 | Command name string                                                                                                | Canonical immutable definition in the concrete aggregate or service family                                                                     |
| `makeContract`                                                      | `{ definition, version, payload, models?, operations?, failures?, guard?, result?, program? }`                     | Canonical version with checked `evaluate(input)`, `operationsSchema` and result codec; one shared program returns only its domain result       |
| `upgradeContract`                                                   | `{ from, version, payload?, models?, operations?, failures?, up?, down?, guard?, result?, program? }`              | New declaration and explicit Effect-returned payload conversion edge                                                                           |
| `makeContract`                                                      | `{ definition, version, resource, models?, operations?, failures?, guard?, result?, program? }`                    | Claims-free Agent-only contract. The unversioned `defineModel` identity types `payload.resourceId`.                                            |
| `upgradeContract`                                                   | `{ from, version, models?, operations?, failures?, guard?, result?, program? }`                                    | Inherits the resource and supplies identity payload adapters in both directions.                                                               |
| `defineAggregateExternalContract` / `defineServiceExternalContract` | `{ name, version, payload, response }`                                                                             | Pure browser-safe external definition with an exact `.externalOperation` operation definition                                                  |
| `makeContinuation`                                                  | `{ definition, version, continues, models, operations, failures?, program }`                                       | Server-only private contract. Receives the admitted `commandId` plus inferred `payload` and `outcome`.                                         |
| `makeExternalContract`                                              | `{ definition, serviceApis?, request, continuation? }`                                                             | Backend provider request and optional private continuation for the exact pure definition                                                       |
| `makeCommandOperation`                                              | `{ destination: { aggregate: definition, version } or { service: definition, version }, contract, continuation? }` | Operation for an exact ordinary command in the destination release’s `contracts`. Declare operations that import a continuation on the server. |
| `db.findFirst`, `db.findFirstOrThrow`, `db.findMany`                | `model, options?`                                                                                                  | Scoped read Effects returning an optional row, a required row or an array. A missing required row fails with `sdk.RowNotFound.make()`.         |
| `ZerospinSuccess.schema`                                            | `{ code, data: Schema }`                                                                                           | Typed domain outcome codec; `.make({ data })` constructs its value                                                                             |
| `makeAggregateContractExtension`, `makeServiceContractExtension`    | Exact ordinary contract and `{ models, operations, program }`                                                      | Server-only behavior applied after the shared operations in the same transaction                                                               |

`models` grants reads through explicitly selected fields, for example `{ item: { model: itemV1, fields: ['name'] } }`. The ID is always available; pass the declared model directly, for example `yield* db.findFirst(itemV1)` in a guard or program. Compatible later model versions can add unrelated fields without changing the contract. A named `operations` definition map grants exact version-specific mutation permission, for example `{ createItem: itemV1.operations.create }`. Omission supplies no recording methods. Ordinary programs may record model, command and same-family external operations. Browser staging validates the whole batch and applies only model operations; it allocates no destination IDs and invokes no transport or provider.

An ordinary shared `program` must include an injected recording-method Effect in its inferred return type. A conditional path can return early with zero operations. Use a query for read-only work. A payload declaration with a void result can omit `program` when the Aggregate or Service release binds a recording extension to that exact contract. Release upgrades check that binding after inheritance.

Programs return only their domain result. Omit the result codec when the result is `undefined`. Persistence records `null`. Ordinary upgrades inherit omitted fields, including callbacks, operation maps and result codecs. TypeScript checks inherited guards and programs against the resulting inputs and result type. Evaluation still validates actual values against their schemas, including refinements. Supplied operation entries replace matching keys. Payload and model patches use `null` to remove an entry. Omitted `up` is an identity edge with source and destination validation. Reverse `down` adapters remain explicit.

Agent-only programs receive exactly `{ resourceId, dueAt }` as their payload.
`dueAt` is the original scheduled timestamp in milliseconds. Omit `result` for
a `void` program, encoded as `null`, or declare a codec to retain success data.
A new Agent-only contract can omit `program` when its result accepts `void`.
Upgrades inherit omitted fields. Patch `operations` and `failures` by key. A `null` value removes an existing entry. When changing `result`, supply a new `program`
unless the inherited program already returns a value the new codec accepts.
The factories reject authored `claims`,
`payload`, `up` and `down`. See [Agent-only contracts](/handbook/contracts-and-operations#agent-only-contracts).

An Aggregate external `request` receives `{ aggregateId, payload, serviceApis }`.
`aggregateId` is the owning instance's address, supplied by the pinned
`AggregateVersionRepo`, not part of the recorded operation payload. A Service
external `request` receives `{ payload, serviceApis }`.

An external request can read a Service release's declared API methods. Bind
`serviceApis: { users: { release: usersV1, methods: ['findUsername'] } }`
on the external implementation, then call
`serviceApis.users.findUsername({ userId, aggregateId })` inside `request`.
`makeSystem` validates the exact Service release and method against the
System's registry. The accepted SystemSpec retains that dependency while the
calling release can execute or recover.

**Private continuations**

Import `makeContinuation` from `@zerospin/sdk/server`. Use the emitting family's
`defineAggregateContract` or `defineServiceContract` for `definition`.
`continues` must be the same object as the `contract` on `makeCommandOperation`
or the pure `definition` on `makeExternalContract`. Each operation accepts
one optional `continuation`. Its program receives the child's admitted
`commandId`, the operation's frozen `payload` and its typed `outcome` directly,
alongside `db`, `operations` and declared failures. The source declaration
supplies the payload and result codecs.

| `continues`         | `payload`                            | `outcome`                                                                                     |
| ------------------- | ------------------------------------ | --------------------------------------------------------------------------------------------- |
| Ordinary command    | Full frozen outgoing command payload | `ICommandOutcome<S, F>` with recognized execution failures, or `{ _tag: 'AdmissionRefused' }` |
| External definition | Full frozen request payload          | `IExternalOutcome<Response>` with the decoded response or `IExternalRequestFailure`           |

Narrow `outcome._tag` before reading `outcome.success` or `outcome.failure`.
Both command execution branches carry the original `finalizedAt`. An omitted
command result is encoded as `null`. `AdmissionRefused` has no destination ID,
position, diagnostic or `finalizedAt`. Both external branches carry
`recordedAt: Date` and neither can produce `AdmissionRefused`.

The continuation program returns a void Effect and may read and change local
models only. Extensions belong on ordinary contracts and can declare the
issuing operation. Keep executable continuations outside browser modules. The
operation registers the continuation in the release’s execution inventory. A
later release can withdraw the operation and retain the continuation for replay.
See the [typed examples](/guides/server-and-external-work#send-an-ordinary-command-to-another-release).

**Evaluation**

Checked evaluation scopes reads, runs the guard, collects operations and validates
the complete batch and result without applying writes. Optimistic staging and
canonical execution use the same ordinary program. The shared guard and
program for an Actor command read the selected rows and allowed fields from
the state before operation application. The canonical transaction checks the
shared writes against the initial and final selections before running any
extension.
The owning canonical transaction prepares complete outgoing intents and encodes the
result as `outcome.success` before committing its model changes and `outcome`.
Failure retains no
successful output or dispatchable work. See [contracts and operations](/handbook/contracts-and-operations)
and [external work](/handbook/external-work).

**Extension-only command**

Declare its payload with `makeContract` and omit the shared program. Attach a
server extension under the contract's key in the exact owner release. For
example, use `extensions: { transferOwnership: transferOwnershipExtensionV1 }`
with this Aggregate extension. Grant the ordinary command on the Actor and
have its guard check authority on the source and destination.

```ts
const transferOwnershipV1 = sdk.makeContract({
  definition: sdk.defineAggregateContract('transferOwnership'),
  version: 1,
  payload: {
    repositoryId: sdk.primitives.id({ abbreviation: 'rep' }),
    destination: sdk.primitives.id({ abbreviation: 'org' }),
  },
  failures: { rowNotFound: sdk.RowNotFound },
});

const transferOwnershipExtensionV1 = server.makeAggregateContractExtension(
  transferOwnershipV1,
  {
    models: { repository: { model: repositoryV1, fields: ['ownerId'] } },
    operations: { move: repositoryV1.operations.move },
    program: ({ db, operations, payload }) =>
      Effect.gen(function* () {
        const repository = yield* db.findFirstOrThrow(repositoryV1, {
          where: { id: payload.repositoryId },
        });
        yield* operations.move({
          resourceId: repository.id,
          property: 'ownerId',
          prevId: repository.ownerId,
          nextId: payload.destination,
        });
      }),
  },
);
```

Use `server.makeServiceContractExtension` for a Service contract. Session
staging predicts no move. After canonical execution changes the owner, the
committed selection removes the row from the former owner's view. For a
command that also has a shared program, the extension runs only after the
shared batch passes both selection checks. See [write checks and extensions](/handbook/contracts-and-operations#check-shared-writes-before-the-extension).

### Historical adapters

On authenticated Actors, `upgradeActor` accepts `up` and `down` objects
with pure synchronous `identity`, `claims` and `access` callbacks. Each
callback takes only its own historical record and returns that record in the
destination version. Identity and access need an adapter in each direction
where the source type cannot be assigned to the destination type. Compatible
records are projected onto the destination schema. Return `Unrecorded` from
`@zerospin/sdk/server` for an unavailable field. An earlier hop may already
have returned that marker, so check it before transforming the field. A
`down` callback can return `DownAdapterRefused` from `@zerospin/sdk` for a
valid record outside its supported range.

For a policy whose old access record contained only `role`, suppose the new
policy also returns `department`. The upgrade can add the field without
forcing the admin replay path to consume it.

```ts
const memberV2 = server.upgradeActor({
  from: memberV1,
  accessSchema: Schema.Struct({ role: Schema.String, department: Schema.String }),
  authorize: authorizeMemberV2,
  up: {
    access: ({ role }) => ({ role, department: server.Unrecorded }),
  },
  guards: {
    deleteMessage: ({ access, failures }) =>
      Effect.gen(function* () {
        const { department } = access;
        if ((yield* access.role) === 'admin') return;
        if ((yield* department) !== 'moderation') {
          return yield* failures.adminRequired.make({ extra: null });
        }
      }),
  },
});
```

Reading an access Effect consumes the fact when the Effect runs. Reading an
identity property in a guard, binding a selection for a read or write, or
checking a protected payload field can consume historical identity. The
[receiving release](/handbook/version-history#adapt-historical-actor-commands)
records an unsupported outcome when evaluation consumes an unavailable fact.
A recorded `null` is a known value.

Only ordinary contract payload adapters receive `{ payload, history }`. For an Actor command, `history.actorName` and `history.actorVersion` identify the original Actor. Use `yield* history.facts({ identity, claimsSchema })` with the original identity declaration and claims schema to read typed, verified facts. The Effect fails if the requested schema disagrees with the recorded facts. Outside Actor replay, `history` is undefined. Contract guards, programs and extensions receive the completed payload.

```ts
const sendMessageV2 = upgradeContract({
  from: sendMessageV1,
  version: 2,
  payload: { sender: null, senderUserId: chatIdentity.userId },
  up: ({ payload, history }) => Effect.gen(function* () {
    const facts = history ? yield* history.facts({
      identity: memberIdentityV1,
      claimsSchema: memberClaimsV1,
    }) : undefined;
    return {
      senderUserId: facts?.identity.accountId ?? payload.sender,
    };
  }),
  down: ({ payload }) => Effect.succeed({ sender: payload.senderUserId }),
});
```

## Operation definitions and recording methods

Models expose canonical operation definitions with `.schema` and `.make`. Pure external definitions expose browser-safe `.externalOperation` operation definitions. Declare an operation definition in the named map to receive a corresponding program method: `operations: { createItem: item.operations.create }` supplies `operations.createItem(props)`. That method lazily constructs, validates, snapshots and records one description, returning a void Effect. Guards receive no recording methods.

| Operation definition                    | Constructor or recording-method arguments  | Behavior                                                                                       |
| --------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| `model.operations.create`               | `{ resourceId, attributes }`               | Complete create; refuses missing required attributes and excess fields                         |
| `model.operations.update`               | `{ resourceId, attributes, mask? }`        | Partial update; a supplied mask retains only its named attributes                              |
| `model.operations.delete`               | `{ resourceId }`                           | Deletion for the exact model and resource                                                      |
| `model.operations.move`                 | `{ resourceId, property, prevId, nextId }` | Ordered-property move; property and value types remain correlated                              |
| Aggregate external `.externalOperation` | `{ payload }`                              | Exact external declaration; aggregate identity and release come from the originating execution |
| Service external `.externalOperation`   | `{ payload }`                              | Exact external declaration; service identity and release come from the originating execution   |

Outside a program, `definition.make(props)` returns a lazy Effect producing the decoded operation. `definition.schema` encodes and decodes that complete operation, restoring its captured canonical model or contract reference. A contract's derived `operationsSchema` handles complete permitted batches. Portable identities and permission facts are independent of local map names.

The source Chain saves `AdmissionRefused` only after verifying a refusal of the exact recorded operation. A bare error, missing declaration, lost reply, stale position or conflict leaves delivery pending. The source retries the same input and position. See [recorded delivery](/handbook/command-lifecycle#follow-a-result-or-a-recorded-command) for assignment recovery and atomic continuation admission.

AggregateChain or ServiceChain retains a declared command failure as
`outcome.failure` with `outcome._tag === 'Failure'`. Execution defects leave
the admitted command pending for recovery.

`useAggregateCommandOutcome({ session, submission })` from `@zerospin/react` observes an exact `{ sessionId, sessionIndex }` returned by staging. It reports `pending` until materialization, then `succeeded` or `failed` with the Aggregate index and, on failure, the public failure. Missing, replaced, or differently bound session rows report `unknown`; neither optimistic staging nor an absent row proves success. This observation is scoped to the live replica, not a durable outcome lookup across a recreated session.

An external operation definition captures the exact pure definition. The originating aggregate or service release must register a same-family backend implementation under `external`, consuming that same object. Its recording method accepts only `{ payload }`; it does not select another owner or release. A payload property named `aggregateId` does not establish framework scope. For another ordinary command in the same System, use `makeCommandOperation`. System composition and original preparation resolve its exact owner definition, release version and trusted contract object; matching names grant no authority. See [external work](/handbook/external-work).

In synchronous tab/server evaluation, suspension is refused and the owning savepoint rolls back. Provider calls belong in external requests. Escaping evaluation failure exposes no batch; retrying the complete evaluation starts a fresh collector. The [computer move continuation](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/applyComputerMoveV1.ts) checks the current board before recording a local update.

## System config and administrative commands

| Export                                                              | Inputs                                        | Result and boundary                                                                            |
| ------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `makeSystem`                                                        | `{ name, aggregates?, services?, ... }`       | Validated executable system; owner registries use exact name/version keys                      |
| `makeSystemSpec`                                                    | `{ system }`                                  | Synchronous projection to serializable `ISystemSpec` display metadata; run outside the browser |
| `makeConfig`                                                        | `{ system, systemId, telemetry?, wrangler? }` | Backend identity and deployment options; imports server-only code                              |
| `validateAggregateSessionCommand` / `validateServiceSessionCommand` | `{ session, contractName, payload }`          | Synchronous `IResult<void, ...>` rehearsal; no retention or resource writes                    |
| `ZerospinApiUrl`                                                    | Layer-provided string                         | API base URL dependency                                                                        |
| `PublishableKey`                                                    | Layer-provided `Redacted<string>`             | Public client key dependency, redacted in ordinary logs                                        |
| `ZEROSPIN_SDK_VERSION`                                              | Constant from package metadata                | SDK manifest version; does not attest backend/system declaration compatibility                 |

## Direct commands with credentials

Use `makeActorApi({ url })` from `@zerospin/sdk/server` in a backend or Worker
that has its own Actor credentials. It requires no Instance secret.

```ts
import { makeActorApi } from '@zerospin/sdk/server';

const api = makeActorApi({ url });
const mailbox = api.getAggregateApi(mailboxV1, mailboxId);
const delivered = yield* mailbox.actors.inboundEmail({ credentials }).receiveEmail(reference);
```

For a Service, call `api.getServiceApi(release)` without an Aggregate ID.
Both bindings expose only authenticated Actors and their active commands.
Supply `{ credentials }` matching the Actor’s `credentialsSchema` and omit
protected payload fields. The release supplies identity, claims and optional
expiry. Only `SystemApi` exposes trusted release commands and `queries`.

Binding is local. Running each command Effect authenticates again, even
when reusing the same binding. See [how the Gateway verifies the caller](/handbook/actors-and-authorization#authenticate-credentials-on-the-server)
and the [direct command outcome and retry rules](#trusted-direct-commands).

## Trusted direct commands

Import `makeSystemApi` from `@zerospin/sdk/server` in a trusted backend.
`makeSystemApi({ url, secretKey })`, `getAggregateApi(release, aggregateId)`,
`getServiceApi(release)` and Actor binding are synchronous and local. The
returned `ISystemApi` is also the argument to a [seed program](/reference/cli#run-a-named-seed-program).

Ordinary commands explicitly granted in the addressed release’s `contracts`
are direct methods on that release API. Call `team.addTeamMember({ userId })`
or `marketplace.createProduct(product)` with the complete payload. Each
`actors` method exposes that Actor’s active grants and takes `{ identity, claims, expiresAt? }` from trusted
authentication. Omit protected fields entirely, including keys set to
`undefined`. `SystemApi` binds them from identity. No credential
verification or Session initialization runs. The release enforces the Actor’s
grant, selections and guards. It also checks authenticated access before
admission and again before fresh original execution.

The method captures the invocation input and returns an Effect. Running it
submits one request. A definite pre-admission refusal fails the Effect. If
the reply is lost, `command-admission-uncertain` means that admission may
already have happened. `command-wait-failed` means the Chain admitted the
command and evaluation could still finish. The SDK never resubmits automatically.
`AggregateChain` or `ServiceChain` assigns a fresh command `id` on each
admission. Use a stable business ID to handle repetition safely.

A finalized command yields `ICommandOutcome`. Inspect `outcome._tag` and read
`outcome.success` or `outcome.failure`. Both branches carry the original
`outcome.finalizedAt` as a `Date`. The call waits for
evaluation of the external continuations named by the original operations,
then returns the addressed release’s original outcome. A parallel release’s
result is specific to that release’s models and guards. An attachment can fail
after a successful message send.
Ordinary outgoing commands proceed independently. A disconnect ends the wait
while admitted work continues. See [the server guide](/guides/server-and-external-work).

Use the [CLI](/reference/cli) to run, seed, and deploy an authored config. Browser Session constructors and React hooks live in `@zerospin/browser` and `@zerospin/react`, respectively.

Use `server.makeSystemSpec({ system })` in server or build code to supply metadata to [`SystemDiagrams`](/guides/system-diagrams). Projection needs the authored declaration, without starting a Zerospin runtime or fetching backend data. Pass the resulting metadata through the application's existing data-loading path; keep executable declarations out of the browser bundle.

`ISystemSpec` stores complete model, Contract, Actor and Agent definitions in
owner-local version registries. A portable Agent schedule is keyed by command
name and records `contractVersion`, `modelName`, `modelVersion` and `fields`.
Mutation metadata uses `{ modelName, version }`. Actor exposed-model projections
remain inline. Pass the normalized JSON directly to `SystemDiagrams` to inspect
the bindings.

## Release API reads

An Aggregate or Service release declares read methods in its `api` map.
A trusted binding exposes them under `queries`. The two release-pinned RPCs
return the declared `IResult<S, F>` directly: `{ _tag: 'Success', success }` or
`{ _tag: 'Failure', failure }`. The Effect yields that result without a
`result` wrapper or `finalizedAt`. Transport, authorization, and RPC decoding
failures fail the Effect instead of returning a declared `Failure`.

Ordinary reads use the release's current materialization, which can lag
finalized commands. An Aggregate Actor can
[bind an Aggregate API by name](/handbook/actors-and-authorization#read-membership-from-another-aggregate)
on the Actor beside `authorize`. Each method Effect then reads through the provider's
finalized position captured for that call. That declaration keeps the
provider release in use while the caller remains executable. Named Aggregate
reads in Actor callbacks and named Service reads in external `request`
callbacks also yield the direct `IResult`, including in `makeSystemHarness`.
Branch on `_tag` before using the value.

## Administrative owner reads

```ts
import { makeSystemApi } from '@zerospin/sdk/server';

const api = makeSystemApi({ url, secretKey });
const team = api.getAggregateApi(teamV1, teamId);
const result = yield* team.queries.welcomeAttachments({ messageId });
if (result._tag === 'Failure') return yield* Effect.fail(result.failure);
return result.success;
```

A named read sees the addressed release’s committed materialization without
Actor filtering. It creates no command or reservation for a later write. Keep
the Instance secret on the backend and verify the application caller’s access
before returning private data. Browser reads use authenticated Session selections.

## Test authored behavior

Import `makeSystemHarness` from the separate Node-only `@zerospin/sdk/testing`
entrypoint for command execution, typed queries, deterministic providers and
scheduled behavior in scoped disposable SQLite. Follow
[the testing guide](/guides/test-authored-behavior) for setup and proof limits.

Use `harness.endAggregateSubscription` for an Aggregate publisher and
`harness.endServiceSubscription` for a Service publisher. Pass the exact
publisher release, the Aggregate instance, the Service name, and the
subscription namespace. The harness stops capturing changes for that publisher
selection and destination Chain. `harness.flush()` delivers the end after
already queued updates, clearing only that source's subscribed rows. These
methods do not model hosted release retirement.

## Results and failure utilities

| Export                                          | Inputs                                                            | Result and use                                                                         |
| ----------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `resolveContractResult`                         | Contract; `{ commandName, contractVersion, result }`              | Effect decoding a retained result and checking exact identity; mismatches fail         |
| `resolveFailure`                                | Contract or `undefined`; public JSON failure                      | Effect recognizing known declared failures while retaining public failure information  |
| `resolveSessionFailure`                         | Aggregate session definition, command name, public failure        | Contract lookup plus failure recognition                                               |
| `ContractError`, `ActorError`, `AggregateError` | `.schema({ code, extra?, ... })` declaration                      | Scoped business failure constructors/codecs used at the corresponding policy use site  |
| `ZerospinError` / `makeZerospinError`           | Error props or a code string                                      | Framework error class and constructor; errors are yieldable in Effect programs         |
| `ensureZerospinError`                           | `{ code, error, message?, preferCauseMessage?, extra?, status? }` | Returns an existing ZerospinError unchanged, or constructs one using the fallback code |
| `isZerospinError`                               | Unknown value                                                     | Recognizes live errors across bundled copies. Decode public JSON separately.           |
| `encodeError`                                   | Error                                                             | Effect converting an error into public transport JSON                                  |
| `matchZerospinErrorCode`                        | `{ failure, onMatch, onUnknown }`                                 | Typed dispatch over recognized codes; always provide the unknown handler               |
| `prettyUnknownFailure`                          | Unknown failure/cause                                             | Bounded diagnostic text for logging                                                    |
| `getBackendTrace`                               | Unknown error                                                     | Backend `{ traceId, spanId }` reference if present, otherwise `null`                   |

`IResult<S, F>` uses `_tag: 'Success'` with `success` or `_tag: 'Failure'` with
`failure`. `ICommandOutcome<S, F>` adds `readonly finalizedAt: Date` to each
branch. The defaults are JSON for `S` and the public failure type for `F`.
The wire format encodes the timestamp as a string. A command with no result
codec succeeds with `success: null`. To decode a retained success, pass
`outcome.success` as `result` to `resolveContractResult` with the exact
`commandName` and `contractVersion`.

`ZerospinSuccess` is an authored domain value that can appear inside a result.
Local staging returns the command with `stagingOutcome: { result, completedAt }`.
Session notifications can report later admission or execution refusals.
See [failures and recovery](/handbook/failures-and-recovery).

## Exported types

These type-only exports support application boundaries without hand-writing shapes:

| Types                                                                                    | Use                                                                                    |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `IAggregateId`, `ISystemId`, `ISystemConfig`                                             | Owner/deployment identities and authored config                                        |
| `ISystemSpec`                                                                            | Serializable declaration metadata returned by `makeSystemSpec`                         |
| `IInferResource`, `IInferCommandPayload`, `IInferPayloadInput`                           | Resource type, decoded payload, and accepted payload input from declarations           |
| `IInferContractOperations`, `IInferContractResult`, `IInferFailure`                      | Operation-codec element types, result-codec types and declared failures                |
| `ICommand`, `IAggregateCommand`, `IServiceCommand`                                       | Commands carrying contract and owner provenance; command identity is `id`              |
| `ISystemApi`                                                                             | Trusted release bindings for direct Actor commands and named reads                     |
| `ISeedProgram`                                                                           | Named CLI `seeds` function: `(api: ISystemApi) => Effect.Effect<void, unknown, never>` |
| `ICommandOutcome<S, F>`                                                                  | `IResult<S, F>` with the original `finalizedAt` on both branches                       |
| `IExternalOutcome<Response>`, `IExternalRequestFailure`                                  | Provider response or request failure with `recordedAt` on the outcome                  |
| `IBrowserCommand`                                                                        | Browser-selected command shape                                                         |
| `IAnyAggregateActorRelease`, `IAggregateActorAuthorization`, `IAggregateQuerySelections` | Aggregate capability declaration/authorization/query types                             |
| `IAnyServiceActorRelease`, `IServiceActorAuthorization`, `IServiceQuerySelections`       | Corresponding shared-service capability types                                          |
| `IDb`, `IResourceDbConfig`                                                               | Typed database configuration for declarations that need it                             |
| `IResult`, `IRecognizedFailure`                                                          | Direct result envelope and locally recognized failure                                  |
| `IErrorJson`, `IAnyError`, `IZerospinError`, `IZerospinErrorJson`                        | Error classes and transport representations                                            |

Prefer the concrete inferred declaration type in application code. Broad `IAny...` types are useful at generic tooling boundaries; they intentionally lose the exact names and versions that keep normal feature code checked.
