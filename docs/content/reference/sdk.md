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
| `makeQueryDbVersion` | `{ models }`                                        | Describes typed administrative reads and whole-row Actor projections                                        |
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

| Export                                        | Inputs                                                                                                                                             | Result and failure boundary                                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAggregate` / `defineService`           | `{ name }`                                                                                                                                         | Stable owner definition; invalid declaration input throws                                                                                             |
| `makeAggregate`                               | `{ definition, version, models?, subscriptions?, actors, contracts?, external?, layer? }`                                                          | Exact Aggregate release with declared contracts and invocation grants                                                                                 |
| `makeService`                                 | `{ definition, version, models, subscriptions?, actors?, contracts?, external?, layer? }`                                                          | Service release with owned models, optional read-only subscriptions and explicit invocation grants                                                    |
| `defineAggregateActor` / `defineServiceActor` | `{ name }`                                                                                                                                         | Stable actor definition                                                                                                                               |
| `makeIdentity`                                | A record of required fields                                                                                                                        | Share these pure fields between contracts, Actors and browser Session definitions.                                                                    |
| `makeActor`                                   | `{ definition, version, db, selections, exposedModels?, contracts?, deprecated?, authentication?, aggregateApis?, authorize?, guards?, session? }` | Authenticate the Actor unless it is `system` or supplies a [background selection](#actor-subscriptions).                                              |
| `upgradeActor`                                | `{ from, version?, exposedModels?, session?, contracts?, deprecated?, selections?, guards?, up?, down?, ... }`                                     | Patch maps by name. The default version is the previous version plus one.                                                                             |
| `upgradeAggregate` / `upgradeService`         | `{ branchFrom, version, ... }` or `{ rebuildFrom, version, ... }`                                                                                  | Inherit the predecessor's definition and patch the release. An Actor entry can supply the Actor directly or `{ actor, selections: db => ({ ... }) }`. |
| `makeGuard`                                   | `{ models, payload: Schema, failures?, program }`                                                                                                  | Reusable Effect check taking `{ db, payload }` that scopes its read capability to the declared models                                                 |

For keyed upgrades, omit an entry to keep it, supply its value to add or replace it, or use `null` to remove it. For Actor grants, first move the command to `deprecated.contracts` to withdraw its inherited active grant. An explicit grant in both maps is invalid. Only `deprecated.contracts` accepts `null` for [grant removal](/handbook/versioning-and-deployment#withdraw-an-actor-grant). The release retains its command inventory for replay.

Register trusted commands on a separately versioned `actors.system` with its own `db`, `selections` and `contracts`. It takes the complete payload and has no authentication, identity, claims, authorization hook or Session.

On authenticated Actors, declare `authentication.identity`, `credentialsSchema`, optional `claimsSchema` and `authenticate`. The result contains `{ identity, claims, expiresAt? }`. Use the same pure identity shape in each Session, including read-only Sessions. Both Session factories derive the client schema from that shape and reject a caller-supplied `claimsSchema`. A protected payload field takes its value from the one identity field with the same reference.

Omit `session` and `exposedModels` for direct-only grants. For a Session declare `exposedModels` on the authenticated Actor alongside `session: {}` or `session: { initialize }`. A Session can select zero or more active commands whose projected reads and exact mutations fit its selected models. Its lock identifies the owner, Actor, contracts, identity and protected bindings. Keep policies on the server.

Both families use [`authorize`](/handbook/actors-and-authorization#check-ongoing-actor-access)
with read-only `db`, verified `identity` and `claims`, and `aggregateApis`.
Aggregate policies also receive `aggregateId`. Succeed with `void` or declare
`accessSchema: Schema.Struct({ role: Schema.String })` on the Actor and return
matching private facts. An Actor guard reads each declared field as an Effect,
for example `yield* access.role`. Shared contracts and extensions receive
neither `kind` nor `claims`. Extensions retain `commandId`. Yield `new ActorAccessDenied()` from `@zerospin/sdk/server` for a definitive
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

Register Agent-only commands in the owner's `contracts` map. Ordinary contracts
can also be granted through an authenticated Actor or `actors.system`. The owner combines these
declarations with `external` into one execution inventory. Repeated references
to one canonical object coalesce. A command name must resolve to one contract
version in that release. External implementations belong only in
`external`. Session definitions and locks contain the selected Actor capabilities.

## Actor subscriptions

An Aggregate or Service release can subscribe to the complete selection of an Actor on the other kind of owner in the same System. Declare `exposedModels` on the source Actor. Use `makeLimitedModel` to restrict the fields of any selected model. A background selection requires a read-only Actor other than `system`, with at least one exposed model. Omit authentication, authorization, Aggregate API bindings, Session, guards and active or deprecated command grants.

A Service release can subscribe to the directory Actor on Organization version 3.

```ts
subscriptions: {
  organizations: {
    aggregate: organizationAggregate,
    version: 3,
    actor: directoryV1,
  },
},
```

An Aggregate release can subscribe to the profile Actor on Users version 1.

```ts
subscriptions: {
  profiles: {
    service: usersService,
    version: 1,
    actor: memberProfilesV1,
  },
},
```

Pass the definition from `defineAggregate` or `defineService` and the standalone Actor declaration. `version` selects the source owner release. `makeSystem` checks that the release uses this exact definition and registers this exact Actor object. Recreating either object with the same name and version fails composition.

The key under `subscriptions` names a read-only namespace. Start it with an ASCII letter and use only ASCII letters or digits. Access each model as `release.subscriptions[namespace][modelName]`. Its key in a query database or Session model map is `<namespace>_<modelName>`, so two subscriptions can expose the same model independently. Application commands can read these models. Only the framework can apply writes, with one [admitted input per namespace](/handbook/system-runtime#deliver-an-actor-selection) for the complete initial selection or each subsequent change.

Use `upgradeService` or `upgradeAggregate` to patch `subscriptions` by namespace. Omit a key to keep its source and set it to `null` to remove it. Use `rebuildFrom` when changing a Service namespace to another Aggregate. A branch copies existing rows, and the new Aggregate cannot clear rows belonging to instances of the previous Aggregate. The framework reserves command names beginning with `importSelection_`.

For shared contracts and browser Session definitions, use the same namespace and the same exposed model declarations with these helpers from `@zerospin/sdk`. They return model values without importing the executable Actor. Only the consuming release’s `subscriptions` declaration establishes delivery.

| Helper                                                   | Row identity                                                                                                                                                                                                                         |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `sdk.aggregateSelectionModels(namespace, exposedModels)` | Each row gets a local `id`. Reserve `aggregateId` and `resourceId` for its source instance and original prefixed ID. See [Team Chatroom’s inbox](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection).             |
| `sdk.serviceSelectionModels(namespace, exposedModels)`   | Each row retains its original ID. The Service Actor can bind `sql.placeholder('aggregateId')` to the verified subscribing instance. See [Organization profiles](/handbook/aggregates-and-services#subscribe-to-a-service-selection). |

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

| Export                                                              | Inputs                                                                                                                      | Result and use                                                                                                                           |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `defineAggregateContract` / `defineServiceContract`                 | Command name string                                                                                                         | Canonical immutable definition in the concrete aggregate or service family                                                               |
| `makeContract`                                                      | `{ definition, version, payload, models?, operations?, failures?, guard?, result?, program? }`                              | Canonical version with checked `evaluate(input)`, `operationsSchema` and result codec; one shared program returns only its domain result |
| `upgradeContract`                                                   | `{ from, version, payload?, models?, operations?, failures?, up?, down?, guard?, result?, program? }`                       | New declaration and explicit Effect-returned payload conversion edge                                                                     |
| `makeContract`                                                      | `{ definition, version, resource, models?, operations?, failures?, guard?, result?, program? }`                             | Claims-free Agent-only contract. The unversioned `defineModel` identity types `payload.resourceId`.                                      |
| `upgradeContract`                                                   | `{ from, version, models?, operations?, failures?, guard?, result?, program? }`                                             | Inherits the resource and supplies identity payload adapters in both directions.                                                         |
| `defineAggregateExternalContract` / `defineServiceExternalContract` | `{ name, version, payload, response }`                                                                                      | Pure browser-safe external definition with an exact `.externalOperation` operation definition                                            |
| `makeExternalContract`                                              | `{ definition, serviceApis?, request, onSuccess, onFailure }`                                                               | Backend provider request and ordinary continuation branches using the definition's codecs                                                |
| `makeCommandOperation`                                              | `{ destination: { aggregate: definition, version } or { service: definition, version }, contract, onSuccess?, onFailure? }` | Browser-safe operation definition for an exact `system`-granted claims-free ordinary command                                             |
| `db.findFirst`, `db.findFirstOrThrow`, `db.findMany`                | `model, options?`                                                                                                           | Scoped read Effects returning an optional row, a required row or an array. A missing required row fails with `sdk.RowNotFound.make()`.   |
| `ZerospinSuccess.schema`                                            | `{ code, data: Schema }`                                                                                                    | Typed domain outcome codec; `.make({ data })` constructs its value                                                                       |
| `makeAggregateContractExtension`, `makeServiceContractExtension`    | Exact ordinary Aggregate or Service contract and `{ models, operations, program }`                                          | Server-only behavior applied after the shared operations in the same transaction                                                         |

`models` grants reads through explicitly selected fields, for example `{ item: { model: itemV1, fields: ['name'] } }`. The ID is always available; pass the declared model directly, for example `yield* db.findFirst(itemV1)` in a guard or program. Compatible later model versions can add unrelated fields without changing the contract. A named `operations` definition map grants exact version-specific mutation permission, for example `{ createItem: itemV1.operations.create }`. Omission supplies no recording methods. Ordinary programs may record model, command and same-family external operations. Browser staging validates the whole batch and applies only model operations; it allocates no destination IDs and invokes no transport or provider.

Programs yield the injected recording-method Effects and return only their domain result. Omit the result codec only when that result is undefined; persistence records null. Ordinary upgrades inherit omitted declaration fields, including operation maps and result codecs; supplied operation entries replace matching keys. Payload/model patches use `null` to remove an entry. Omitted `up` is an identity edge with source/destination validation; reverse `down` adapters remain explicit. A payload-only public contract can omit `program`; checked evaluation then returns an empty batch with an undefined result.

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

External backend implementations declare a provider `request` and
`onSuccess` and `onFailure` branches. Each branch names an ordinary
continuation contract and a synchronous payload mapper. The emitting release
constructs the ordinary payload from the frozen request and the first retained
observation. Register each branch's exact ordinary version in the emitting
release's `contracts` inventory. The recorded operation and selected branch
authorize the follow-up. Successor releases can keep an inventory entry for
replay and use ordinary version adapters.

Checked evaluation scopes reads, runs the guard, collects operations and validates
the complete batch and result without applying writes. Optimistic staging and
canonical execution use the same ordinary program. Actor commands retain selected
rows and exposed columns, and reads do not see earlier recorded model operations.
The owning canonical transaction prepares complete outgoing intents and encodes the
result as `outcome.success` before committing its model changes and `outcome`.
Failure retains no
successful output or dispatchable work. See [contracts and operations](/handbook/contracts-and-operations)
and [external work](/handbook/external-work).

### Historical adapters

`upgradeActor` accepts pure synchronous `up` and `down` functions on authenticated Actors. Each receives `{ identity, claims }` in the input version and returns both records in the destination version. Omit a direction when the existing facts already satisfy that version. Return `Unrecorded` from `@zerospin/sdk/server` for an unavailable field. An earlier adapter may already have returned `Unrecorded`, so narrow the field before transforming it. The [receiving release](/handbook/version-history#adapt-historical-actor-commands) resolves it on use.

Only ordinary contract payload adapters receive `{ payload, history }`. For an Actor command, `history.actorName` and `history.actorVersion` identify the original Actor. Use `yield* history.facts({ identity, claimsSchema })` with the original identity declaration and claims schema to read typed, verified facts. The Effect yields `undefined` for `system` and fails if the requested schema disagrees with the recorded facts. Outside Actor replay, `history` is undefined. Contract guards, programs and extensions receive the completed payload.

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

The source Chain logs an explicit terminal admission refusal with the source operation position, destination address and refusal code, then consumes its pending row. Transport errors, lost replies and admission capacity leave delivery pending. For executed commands, the source Chain retains the destination’s finalized outcome on `commandOperationOutbox` until it admits the continuation and deletes that row atomically. The branch payload Effect receives the frozen outgoing payload and the decoded success or recorded destination failure. Authors choose the business facts to preserve in the continuation payload.

AggregateChain or ServiceChain retains a declared command failure as
`outcome.failure` with `outcome._tag === 'Failure'`. Execution defects leave
the admitted command pending for recovery.

`useAggregateCommandOutcome({ session, submission })` from `@zerospin/react` observes an exact `{ sessionId, sessionIndex }` returned by staging. It reports `pending` until materialization, then `succeeded` or `failed` with the Aggregate index and, on failure, the public failure. Missing, replaced, or differently bound session rows report `unknown`; neither optimistic staging nor an absent row proves success. This observation is scoped to the live replica, not a durable outcome lookup across a recreated session.

An external operation definition captures the exact pure definition. The originating aggregate or service release must register a same-family backend implementation under `external`, consuming that same object. Its recording method accepts only `{ payload }`; it does not select another owner or release. A payload property named `aggregateId` does not establish framework scope. For another ordinary command in the same System, use `makeCommandOperation`. System composition and original preparation resolve its exact owner definition, release version and `system`-granted contract object; matching names grant no authority. See [external work](/handbook/external-work).

In synchronous tab/server evaluation, suspension is refused and the owning savepoint rolls back. Provider calls belong in external requests. Escaping evaluation failure exposes no batch; retrying the complete evaluation starts a fresh collector. [Shopping's quotation continuation](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/applyPurchaseQuoteV1.ts) validates retained lines before recording authoritative pricing and payment work.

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
expiry. Only the trusted API exposes `actors.system` and `queries`.

Binding is local. Running each command Effect authenticates again, even
when reusing the same binding. See [how the Gateway verifies the caller](/handbook/actors-and-authorization#authenticate-credentials-on-the-server)
and the [direct command outcome and retry rules](#trusted-direct-commands).

## Trusted direct commands

Import `makeSystemApi` from `@zerospin/sdk/server` in a trusted backend.
`makeSystemApi({ url, secretKey })`, `getAggregateApi(release, aggregateId)`,
`getServiceApi(release)` and Actor binding are synchronous and local. The
returned `ISystemApi` is also the argument to a [seed program](/reference/cli#run-a-named-seed-program).

Each `actors` method exposes the Actor’s active contract names on the exact
release. `actors.system()` takes no facts and requires the full payload.
An authenticated Actor takes `{ identity, claims, expiresAt? }` from trusted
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
external continuations and their external descendants, then returns the
original outcome. An attachment can fail after a successful message send.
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
A trusted binding exposes them under `queries`. Each Effect yields the
authored `IResult`. Transport and input decoding failures fail the Effect.

Ordinary reads use the release's current materialization, which can lag
finalized commands. An Aggregate Actor can
[bind an Aggregate API by name](/handbook/actors-and-authorization#read-membership-from-another-aggregate)
on the Actor beside `authorize`. Each method Effect then reads through the provider's
finalized position captured for that call. That declaration keeps the
provider release in use while the caller remains executable.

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
| `IBrowserCommand`                                                                        | Browser-selected command shape                                                         |
| `IAnyAggregateActorRelease`, `IAggregateActorAuthorization`, `IAggregateQuerySelections` | Aggregate capability declaration/authorization/query types                             |
| `IAnyServiceActorRelease`, `IServiceActorAuthorization`, `IServiceQuerySelections`       | Corresponding shared-service capability types                                          |
| `IDb`, `IResourceDbConfig`                                                               | Typed database configuration for declarations that need it                             |
| `IResult`, `IRecognizedFailure`                                                          | Direct result envelope and locally recognized failure                                  |
| `IErrorJson`, `IAnyError`, `IZerospinError`, `IZerospinErrorJson`                        | Error classes and transport representations                                            |

Prefer the concrete inferred declaration type in application code. Broad `IAny...` types are useful at generic tooling boundaries; they intentionally lose the exact names and versions that keep normal feature code checked.
