---
title: Browser sessions and SDK
description: Import browser-safe authoring helpers, construct session definitions, and own a live capability's lifecycle.
order: 2
---

## Browser SDK

```ts
import * as sdk from '@zerospin/sdk';
import {
  makeConnectedAggregateSession,
  makeConnectedServiceSession,
  makeStandaloneAggregateSession,
  makeMockAggregateSession,
  makeMockServiceSession,
} from '@zerospin/browser';
import {
  useConnectedAggregateSession,
  SessionProvider,
  SessionReady,
  useSession,
  useLiveQuery,
} from '@zerospin/react';
```

These are three separate package entry points. `@zerospin/sdk` holds shared domain authoring and staging. `@zerospin/browser` adds session definition construction and browser session ownership. `@zerospin/react` owns React integration. Do not import `@zerospin/sdk/server`, backend system/config modules, or executable external contracts into a browser dependency graph.

The [shared SDK barrel](https://github.com/morgs32/zerospin/blob/main/packages/sdk/src/index.ts) exports the following shared authoring surface; exact inputs are covered in the [root reference](/reference/sdk):

| Task                          | Browser-safe exports                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Models and queries            | `defineModel`, `makeModel`, `upgradeModel`, `makeQueryDbVersion`, `makeId`, `makeIdSchema`, `prefixId`, `primitives`                                                                                                |
| Contracts                     | `defineAggregateContract`, `defineServiceContract`, `makeContract`, `upgradeContract`, `makeGuard`                                                                                                                  |
| Reads and resource operations | `db.findFirst`, `db.findFirstOrThrow`, `db.findMany` on a scoped read database. Model declarations expose `operations.create/update/delete/move` descriptors                                                        |
| Result/failure recognition    | `resolveContractResult`, `resolveFailure`, `resolveSessionFailure`, `ZerospinSuccess`                                                                                                                               |
| Layer dependencies            | `ZerospinApiUrl`, `PublishableKey`, `CuidFactory`, `NanoIdFactory`                                                                                                                                                  |
| Errors                        | `ContractError.schema(...)`, `ActorError`, `AggregateError`, `makeZerospinError`, `ensureZerospinError`, `encodeError`, `isZerospinError`, `matchZerospinErrorCode(...)`, `prettyUnknownFailure`, `getBackendTrace` |
| Metadata                      | `ZEROSPIN_SDK_VERSION`                                                                                                                                                                                              |

Its type-only exports include `IAggregateId`, `IInferResource`, `IInferCommandPayload`, `IInferPayloadInput`, `IInferContractOperations`, `IInferContractResult`, `IInferFailure`, `ICommand`, `IAggregateCommand`, `IServiceCommand`, `ICommandOutcome`, `IExternalOutcome`, `IExternalRequestFailure`, `IDb`, `IResourceDbConfig`, `ISystemConfig`, `ISystemId`, `IResult`, `IRecognizedFailure`, `IAnyError`, `IZerospinError`, `IZerospinErrorJson`, and `IErrorJson`. A type-only config import does not initialize a server config; importing the executable backend declaration does.

## Stage and validate commands

These six functions are exported by both `@zerospin/sdk` and `@zerospin/react`:

| Export                            | Inputs                               | Return and boundary                                                                               |
| --------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `stageAggregateSessionCommand`    | `{ session, contractName, payload }` | Synchronous `IResult` with the Session submission and typed `stagingOutcome.result` on success    |
| `validateAggregateSessionCommand` | Same inputs                          | Synchronous `IResult<void, ...>` from a rehearsal that consumes no real IDs and retains no writes |
| `makeAggregateSessionModelId`     | `{ session, model }`                 | Typed prefixed resource ID, synchronously generated through the initialized session               |
| `stageServiceSessionCommand`      | `{ session, contractName, payload }` | Synchronous `IResult` with the Session submission and typed `stagingOutcome.result` on success    |
| `validateServiceSessionCommand`   | Same inputs                          | Synchronous `IResult<void, ...>` from a rehearsal that retains no operations                      |
| `makeServiceSessionModelId`       | `{ session, model }`                 | Typed prefixed resource ID from the initialized service session                                   |

Standalone sessions use the Aggregate helpers. Backend Agents [schedule commands](/reference/sdk#agent-command-schedules) from committed owner rows. Browser predictions cannot trigger or cancel a schedule.

Successful staging commits the original command, local changes and inverses
in the Session replica. Read `success.sessionId`, `success.sessionIndex` and
`success.stagingOutcome` for the local submission and its result and completion
time. The submission preserves the input and has no canonical `id`.
AggregateChain or ServiceChain assigns that ID on first connected admission.
Treat command IDs as opaque strings.

Validation rehearses the command against the current projection. It reserves
no resources and cannot guarantee admission or execution. Expected validation
failures remain silent. Declared staging refusals return `Failure` and update
`store.failure` without stopping the Session. Unexpected defects can throw
even on a synchronous call. The Session retains the terminal error, blocks
execution and lets `SessionReady` throw the error to the nearest error boundary.

Generate resource IDs with the actual `model` declaration. The ID helpers
require a ready Session. Keep a generated ID stable across retries of the
same creation.

### What survives a reload

After the replica commits, the browser attempts a best-effort `localStorage`
journal write before staging returns. A failed write leaves staging successful.
Closing the tab before SharedWorker retention can then lose the edit.
A supported runtime can recover connected originals from either store
under the same authenticated binding and producer. Recovery requires no
HTTP service worker, Vite plugin or shutdown hook. An unavailable connection
preserves work for retry. [Definitive Actor denial](/handbook/actors-and-authorization#handle-revocation-and-outages)
retires the affected binding. Unsaved form fields and unfinished uploads remain
the application's responsibility.

Only an installed subscription snapshot or delta records the matching
`nodeId`, `nodeIndex` and `pushIndex` in the Session and permits journal
cleanup. Submission can return before or after installation. A gap or
subscriber overflow causes a fresh snapshot with outstanding command coverage.
An earlier snapshot that lacks an allocation cannot clear the original.

After retention, what a peer reads depends on the Session.

- **Connected Aggregate or Service.** `AggregateNode` and `ServiceNode` share
  retained offline edits. A live peer and a reopened tab on the same binding
  see each prediction once, even before the owner executes the command.
- **Standalone Aggregate.** Only the originating tab keeps its pending
  prediction. The SharedWorker retains the original in shared `pushIndex`
  order. Peers read committed changes and their own predictions. If replay
  becomes impossible, the tab hides that prediction while the original
  awaits execution. Only the live originating Session reports a final refusal.

See [staging through execution](/handbook/sessions-and-synchronization#know-what-success-means).

### Read connected progress

| Field                                                         | Meaning                                                                    |
| ------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `nodeState.uncertainHandoffs`                                 | Number of pending local originals still missing installed Node coordinates |
| `nodeState.admittedThroughPushIndex`                          | Producer prefix known to have reached Chain admission                      |
| `nodeState.outcomeIndex`                                      | Contiguous producer prefix with matching retained finals                   |
| `aggregateIndex` or `serviceIndex` and `dispositionChainHash` | Installed selected-resource checkpoint                                     |

A matching final position can resolve an original even when no selected rows
changed. A null `failure` alone proves neither resolution nor execution success.
The selected command carries `failure: PublicFailure | null`. Private refusal
disclosure requires the originating Actor identity, Node and Session binding.
AggregateVersionChain or ServiceVersionChain retains each release's evaluated
command with `outcome._tag`, `outcome.success` or `outcome.failure`, and
`outcome.finalizedAt`.
AggregateChain or ServiceChain independently records the original execution's
`outcome`. The Session preserves the original `stagingOutcome.result`. See [selected history](/handbook/selected-views#from-selected-history-to-a-session).

## Session definitions

A definition factory validates and captures executable declarations; it does not open storage or start connections. The [Agent release factories](/reference/sdk#agent-command-schedules) declare backend schedules independently of browser Sessions.

| Export from `@zerospin/browser`  | Configuration                                                                                          | Instance use                                                          |
| -------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| `makeAggregateSessionDefinition` | Pure System/session name, aggregate name/version, actor name/version, `identity`, models and contracts | Shared executable session definition for tab, Node and worker         |
| `makeServiceSessionDefinition`   | Pure System/session name, service name/version, actor name/version, `identity`, models and contracts   | Shared executable service session definition for tab, Node and worker |
| `makeAggregateAgentRelease`      | `{ agentName, agentVersion, aggregateName, aggregateVersion, commandSchedules }`                       | Register in `aggregates[name].agents` under the Agent name            |
| `makeServiceAgentRelease`        | `{ agentName, agentVersion, serviceName, serviceVersion, commandSchedules }`                           | Register in `services[name].agents` under the Agent name              |

Aggregate, service, and standalone session definitions can compose explicit declaration modules where supported; duplicate names or invalid emitted model scope are rejected. Keep each authored definition in its own file and its application Layer in a separate module.

In `makeServiceSessionDefinition`, list models received from [Aggregate subscriptions](/reference/sdk#read-an-aggregate-subscription) under `aggregateModels`. The Session needs the Aggregate ID to distinguish resources with the same ID from different instances. In `makeAggregateSessionDefinition`, list models received from a Service under `serviceModels`. Both use the publishing Actor’s exposed model declarations.

Concrete aggregate, service and standalone constructors receive a pure session definition, an application layer and a bundler SharedWorker URL as separate props. The application worker registers that same pure session definition with its independent execution layer and SQLite WASM asset. Each connected or standalone constructor requires `sharedWorkerUrl`: the `?sharedworker&url` import.

A connected worker verifies every attachment separately before selecting the Node.
[Session hosts and storage](/handbook/session-hosts#open-a-connected-browser-session)
explains identity, database ownership and resuming a saved checkpoint.

Backend API URL and publishable key come from the browser Layer; publishable keys use `Redacted.make(value)`. Secret keys belong on the server.

### Wire the executable SharedWorker

Export one pure session definition per defining file and import that same object
from the tab and its worker entrypoint. Definitions include `systemName` and the
exact owner, Actor, `identity`, models and contracts. Declare the identity fields
directly or import the shared identity declaration. Local hosts use the default
schema derived from `identity`. Keep backend Actor releases out of browser bundles. Construction starts no worker or database.
`makeSharedWorker` registers one definition for that executable entrypoint:

```ts title="src/game.node.worker.ts"
import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url';
import { gameSessionDefinition } from './gameSessionDefinition';

makeSharedWorker({
  sqliteWasmUrl,
  sessionDefinition: gameSessionDefinition,
});
```

Supply a `layer` there when its checked replay needs application services. The
tab's constructor receives its own application `layer` and the executable
`?sharedworker&url` import; the domain definition contains neither. See
[the Tic Tac Toe worker](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/game.node.worker.ts).

### Remove application files after Actor denial

Register `onAggregateAccessDenied` in the connected Aggregate's SharedWorker.
For example, a mailbox with separate mail and settings Actors can put the
following callback in the mail entrypoint. Here `files.removeMailbox` deletes
the matching IndexedDB records in one transaction and tolerates a retry.

```ts
makeSharedWorker({
  sqliteWasmUrl,
  sessionDefinition: mailSession,
  async onAggregateAccessDenied({ userId, aggregateId, sessionKey }) {
    await files.removeMailbox({ userId, mailboxId: aggregateId, sessionKey });
  },
});
```

The callback receives `apiUrl`, `systemName`, `aggregateName`, `aggregateVersion`,
`aggregateId`, `actorName`, `actorVersion`, `sessionName`, `userId`, `sessionKey`
and the retired local `storageGeneration`. Use `sessionKey` to distinguish
verified identities within a single account and mailbox. A
settings denial must leave ordinary mail and its files available.

Capture a writer from the initialized connected Aggregate session **before**
starting an upload. Keep network I/O outside the writer. A late callback cannot
enter the write after disposal, a user switch, retirement or replacement of the
Node's producer. Let the returned promise settle only after the local transaction
commits.

```ts
const write = session.getLocalStorageWriter();
const result = await upload(file);
await write(() => files.recordUpload(result));
```

The writer shares a Web Lock with [local cleanup](/handbook/session-hosts#retire-a-denied-node).
Cleanup waits for writes that have already started. Production repair also
waits for them before replacing the producer. Only writes made through this
API have that ordering guarantee.

## Diagnose SharedWorker startup

Connected Aggregate and Service sessions accept `diagnostics: true` for
successful startup milestones. Leave it omitted or `false` to keep ordinary
successful startup quiet. Aggregate diagnostics retain their existing Effect
spans and worker telemetry; Service diagnostics cover tab-side startup without
adding a Service worker telemetry bridge. React managed session hooks accept the
same option in their session inputs.

A failed connection automatically emits one bounded `console.error` record per
page-side attempt in every environment, independently of that option. The record
identifies the current phase, last completed milestone, elapsed time, reason,
sanitized module URL, and acquisition client ID. Worker-local records include
caught bootstrap failures and available uncaught error/rejection evidence. Use
the client ID to correlate both consoles when bootstrap reached the worker.

If a standalone document fails to open, the SharedWorker also reports which
attachment step failed, such as `storage.open`, `node.initialize`, or
`owner.snapshot`. The Session keeps the startup error even when closing the
RPC connection triggers a disconnect. A disconnected worker can still be the
first failure.

For example, a record with `reason: 'startup-timeout'`,
`phase: 'client.bootstrap'`, and `lastCompletedPhase: 'worker.construct'` means
construction completed but bootstrap acceptance did not finish before the
existing deadline. It does not prove a module-import error. A `worker-error`
record can add native event type and source location even when the browser
supplies no error object. `message-error` identifies message deserialization
failure rather than establishing a disconnected RPC session.

Automatic records select connection metadata, fixed error categories, and
recognized connection/snapshot failure codes. Validation errors use a fixed
summary; rendered messages, stacks, custom names/codes, and event messages are
omitted. Nested causes receive the same bounded projection, including already
formatted string causes. Module/source URLs omit credentials, query strings and
fragments. Enabling `diagnostics` does not reveal these omitted details.

Diagnostic formatting/console failures cannot change session behavior. Original
errors continue through the existing session/store and React error presentation;
failure/retry behavior and public RPC error encoding remain unchanged. Native
browser reporting and developer inspection remain separate from these records.

To investigate a failure in Chrome:

1. Enable **Preserve Log** in the page Console and Network panels before
   reproducing it. Open `chrome://inspect/#workers` and inspect the SharedWorker
   console separately; check console context filters if worker output is missing.
2. Save the first failed attempt's record and match its client ID with available
   worker records before retrying. The next acquisition has a distinct client ID.
3. Compare the awaiting phase and last completed milestone. When startup failed
   before framework code executed, use the module request/worker inspector: the
   page may receive only a generic worker event and no underlying cause.

See [Chrome Console preservation](https://developer.chrome.com/docs/devtools/console/reference/#persist),
[Network preservation](https://developer.chrome.com/docs/devtools/network/reference/#preserve-log),
and the [HTML worker startup algorithm](https://html.spec.whatwg.org/multipage/workers.html#worker-processing-model).

## Session instance

Each concrete constructor creates an independent cold facade:

| Constructor                      | Inputs beside pure `definition`                                                                            |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `makeConnectedAggregateSession`  | `sharedWorkerUrl`, `layer`, `aggregateId`, `connectedUser`, optional `diagnostics`                         |
| `makeConnectedServiceSession`    | `sharedWorkerUrl`, `layer`, `connectedUser`, optional `diagnostics`                                        |
| `makeStandaloneAggregateSession` | `sharedWorkerUrl`, `aggregateId`, `identity`, `backupPath`, optional `resources` and a layer when required |
| `makeMockAggregateSession`       | `aggregateId`, `identity`, optional `resources` and `standalone`, and a layer when required                |
| `makeMockServiceSession`         | `identity`, optional `resources` and a layer when required                                                 |

Fixed selection, identity, backup path, and seed inputs belong to that instance. A credentials callback should read the latest credentials without changing those fixed inputs.

```ts
import { makeConnectedAggregateSession } from '@zerospin/browser';
import {
  selectConnectedUser,
  type IConnectedUserAuth,
} from '@zerospin/browser/connectedUser';

import workerUrl from './game.node.worker?sharedworker&url';
import { applicationLayer } from './applicationLayer';
import { gameSessionDefinition } from './gameSessionDefinition';

export async function openGameSession(
  aggregateId: string,
  auth: IConnectedUserAuth,
) {
  const { revision } = await selectConnectedUser(auth.userId);
  const session = makeConnectedAggregateSession({
    definition: gameSessionDefinition,
    sharedWorkerUrl: workerUrl,
    layer: applicationLayer,
    aggregateId,
    connectedUser: { ...auth, revision },
  });
  try {
    await session.initialize();
    return session;
  } catch (error) {
    await session.dispose();
    throw error;
  }
}
```

The caller owns the returned session and calls `await session.dispose()` when its screen/application lifetime ends. Keep the instance initialized while it is needed; disposing immediately after staging is not a durability handshake. React applications normally let `useConnectedAggregateSession(definition, options)` own this lifetime and publish its handle through `SessionProvider` instead.

After `await session.initialize()`, read `session.identity` for the decoded fields declared by the Actor.
Connected Sessions use the verified identity, including when restored offline. Mock and standalone
Sessions use the identity captured at construction. For a team Aggregate, `session.identity.userId`
identifies the member and `session.aggregateId` identifies the team. Service Sessions have no Aggregate ID.

These properties are readonly. Reading them before initialization, while readiness is withdrawn or
after disposal throws `session-not-initialized`. Renewal preserves identity. Open a new Session to
change identity.

| Member                                | Behavior                                                                                                                                                     |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `initialize(options?): Promise<void>` | Starts the captured identity, acquires dependencies/storage/connections, and resolves when readiness is published; rejects on failed bootstrap               |
| `dispose(): Promise<void>`            | Revokes readiness synchronously and then releases the runtime/resources; dispose every manually owned instance                                               |
| `runSync(effect)`                     | Runs synchronous Effect work through the current private lifetime; returns its value or throws; async suspension is invalid                                  |
| `runPromise(effect, options?)`        | Runs Effect work in that private lifetime; returns a Promise; supports Effect run options and rejects on escaping failure                                    |
| `store`                               | Published projection/readiness/telemetry state and subscriptions; ordinary UI reads through hooks                                                            |
| `onInitialized(handler)`              | Aggregate, service, and standalone only: one-shot success-only readiness subscription; already-ready registration invokes synchronously; returns unsubscribe |
| `sessionId`                           | Current live session ID or `null` when unavailable                                                                                                           |
| `sessionDefinition`                   | Captured session definition                                                                                                                                  |
| `reportFailure(report)`               | Synchronously reports a command refusal, nonterminal recovery notice or terminal session error into the existing store                                       |
| `reset()`                             | Standalone-only; resets its captured local state/backup to the standalone initialization                                                                     |

To remove offline access, call `await clearConnectedUser()` from
`@zerospin/browser/connectedUser`. Disposal releases this facade and preserves
the origin's saved user.

General `runSync` and `runPromise` work lazily acquires application services,
including before initialization, without publishing readiness. Command staging,
validation and model-ID helpers first require a usable initialized capability.
Saved execution delegates select the current lifetime after ordinary
reinitialization; work already submitted belongs to the lifetime that admitted it.
Duplicate initialization throws synchronously. After ordinary disposal, execution
rejects until another initialization establishes a lifetime; a terminal failure
requires a new instance. `dispose()` acknowledges local cleanup; it does not prove
that the shared Node's transport, SQLite or namespace lease has closed.

A browser app can construct a fresh connected facade and call
`initialize({ retryConnection: true })`. Only blocked
`node-subscription-closed` or `node-subscription-timeout` transport attempts are
eligible after the preceding attempt drains. Retry preserves Node identity,
resources, pending commands and checkpoints. Ordinary attach/resume does not clear
blocked work. Authentication, admission, projection, persistence and checkpoint
failures retain their own recovery policy; see
[failures and recovery](/handbook/failures-and-recovery).

The facade has no public `accept`, `pushNow`, or mutable runtime field. Lower-level worker/DevTools capabilities are separate from application session APIs. After an owner unmounts, use its replacement session rather than keeping the old one in a closure.

## Mock session instance

[`makeMockAggregateSession({ definition, aggregateId, identity, resources?, standalone?, layer? })`](https://github.com/morgs32/zerospin/blob/main/packages/browser/src/makeMockAggregateSession.ts) and `makeMockServiceSession` own real in-memory sessions from their corresponding pure definitions. Supply the decoded `identity` declared by the Session even when the Session has no commands. Only Aggregates take an `aggregateId`. Each seeded resource must include the model's framework fields. For each model in a Service Session’s `aggregateModels`, seed `{ aggregateId, resource }` with the original resource ID. This lets two Teams both supply `inv_offer`. Seed other models with the resource directly. Initialize and dispose it with the same explicit ownership as other manually constructed sessions. It needs no worker factory, API configuration or credentials.

Both mocks validate and stage commands in memory. The Session fills protected fields from the captured identity before prediction. Omit those fields from the caller payload. Supplying a protected key, even with the same value or `undefined`, returns `session-protected-payload-field` without a prediction or command row. Local identity grants no backend access.

Mocks use connected Actor views by default. To exercise complete local references,
pass `standalone: true` to `makeMockAggregateSession` or `useMockAggregateSession`.
The real `makeStandaloneAggregateSession` checks that its definition includes both
ends of every `modelRef` before opening storage. The System name alone does
not determine which reference rules apply.

The `layer` property is optional only when replay requires no services beyond the built-in session runtime. If a declared program needs application services, the factory requires a layer providing them and preserves its services in `runSync`/`runPromise`. In React, use `useMockAggregateSession(definition, options)` or [`useMockServiceSession`](/reference/react#mock-sessions). Publish the handle through `SessionProvider` and keep the same `SessionReady` and `useSession(definition)` readers used by connected acquisition.

## Worker entry and storage

A standalone Session takes the same `identity` and separate `aggregateId` as an Aggregate mock. `backupPath` parameters can use `aggregateId` and string or number fields of `identity`. Keep the resolved path and address stable to [reopen a document](/handbook/session-hosts#execute-in-a-standalone-worker).

Standalone constructor inputs accept `discardUnrestorable: true` when the
application explicitly treats its local document as disposable. The default is
false. The same option is accepted by `useStandaloneAggregateSession`.
During attachment, the standalone owner may discard its exact locked partition
once when retained metadata, checkpoint, resource, or original/final command
validation proves it unreadable. Attachment audits all retained originals and
finals, including resolved originals, independently of browser pending commands.
It validates captured seed resources first and
restores those seeds under a fresh producer identity. For an already-attached
owner, live clients acknowledge reset before destructive work; the owner rechecks
the document after fencing and preserves a document repaired in that interval.
Readiness and failure still flow through the ordinary managed handle and
`SessionReady`; this adds no managed reset method or consumer delivery waiter.

This opt-in does not reset healthy state, generic exceptions, worker/WASM or
storage access failures, foreign identity, invalid input seeds, or a failed
attempt's replacement. A page reload opens the same partition with a new owner.
Explicit standalone `reset()` replaces rows on a compatible partition.

On open, `StandaloneAggregateNode.initialize` calls
`AggregateNodeStorage.initializeFixed` to check SQLite version 25 and the
physical schema, including [model references](/handbook/models-and-ids#choose-a-local-reference-or-a-typed-id).
A version conflict reports `node-storage-reset-required`. A missing foreign
key reports `node-storage-upgrade-schema-mismatch`. Both leave the stored rows
and original commands intact, even with `discardUnrestorable: true`. There is
no migration from version 24. Use empty affected storage with separate approval
for any reset.

After an automatic replacement succeeds and its new snapshot validates, affected
live connections receive the nonterminal `standalone-state-reset` notice through
the session store with `origin: 'recovery'`. React's existing `onFailure` observer
receives the same notice, including when cold initialization resets storage before
the page has a Node subscription. The notice reads “Your saved local document could
not be restored and was reset to its initial state.”

The notice does not make readiness fail or block successful recovery. A concurrent
repair that avoids replacement, a failed replacement, and explicit `reset()` do
not emit a reset-success notice. A later healthy attachment does not receive an
old notice. Keep the normal observer mounted through initialization; no `onReset`
callback is added.

Each aggregate, service, or standalone session has its own application-owned worker entry, and that entry registers its pure session definition. The frontend bundler emits that worker and the SQLite WASM asset with the application.

Standalone sessions register their pure session definitions in an authored worker entry through the public package subpath:

```ts title="src/guest.worker.ts"
import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import sqliteWasmUrl from '@zerospin/browser/sqlite.wasm?url&inline';
import { guestGameSessionDefinition } from './guestGameSessionDefinition';

makeSharedWorker({
  sqliteWasmUrl,
  sessionDefinition: guestGameSessionDefinition,
});
```

Vite's `?url&inline` bundles durable SQLite with the standalone worker so opening local storage does not depend on a separate network request. Give each session its own worker entry. See [guest-to-account transfer](/guides/guest-to-account) for the complete standalone session definition and [React and Next.js](/guides/react-and-nextjs) for browser bundling and client boundaries.

The tab projection, durable SharedWorker SQLite state, and backend projection are
separate persistence boundaries. Connected Aggregate and Service recovery runs in
production and development. A bounded cycle first preserves the validated
original-command stream and producer identity while reinstalling an authenticated
baseline. If that stream is unrecoverable, it may replace only the affected
namespace with a fresh producer and report possible local-work loss. Fresh
snapshot validation and live attachment reset acknowledgements precede destructive
work. Failed authentication, connectivity or snapshot proof preserves storage.
Reloading the page starts another attempt; ordinary reconnects do not.
Applications acquire no connected `reset()` API. See
[recovery behavior](/handbook/failures-and-recovery#connected-session-recovery).

### Connected browser storage upgrades

The `userId` passed to `selectConnectedUser` names the application's local
account. A connected Session also needs the complete verified Actor identity
and the versioned bindings declared by its Session definition. The identity can
use any declared fields. Changing accounts or any identity field selects a
separate producer and preserves the previous producer's work. After an account
switch, open online once to restore offline discovery for that account.
A renewed expiry or a change to backend policy claims alone keeps the Node.

For a Session lock that predates the identity declaration or an Aggregate
producer without a verified author, use the previous runtime to submit pending
commands, wait for their outcomes and sign out there before upgrading. If the
current login still points to that earlier Aggregate or Service producer,
opening reports `node-storage-upgrade-identity-required`. Flat claims cannot
establish the original author. Earlier protected Aggregate commands also
retain backend policy claims that the current reader cannot reuse. Signing out
or switching accounts clears the login's discovery references and leaves the
originals in their previous storage.

A Service discovery record can omit the local account field and still reopen
offline if the verified identity, bindings and selected account reproduce the
stored Session key.

An interrupted Aggregate deletion must identify the retired storage generation.
If an earlier cleanup record lacks that generation, opening reports
`node-discovery-incomplete` and preserves the record. Finish that pending
deletion with the runtime that started it before switching builds.

Connected Aggregate and Service Nodes keep original commands, producer identity
and admission progress in SQLite. The browser's selected-command transport
uses a retained snapshot and contiguous finals to rebuild affected read tables
under the Node lease. A pending offline move stays visible once.

For a host with [paged Aggregate delivery](/handbook/sessions-and-synchronization#install-paged-aggregate-changes),
`AggregateNode.initializePagedStorage` opens the confirmed tables directly.
It upgrades a compatible version 25 journal under the Node lease and preserves
the original producer, Session pairs, push order, staging outcomes and pause
state. A selected final matching a submission lacks the complete original
execution outcome. Opening reports `node-storage-upgrade-original-outcome-required`
and leaves the previous database intact. Recover the original result and
execution time before upgrading that journal.

When only the confirmed resources need replacement, opening returns
`needsSnapshot: true`. Reading the view offline reports
`node-read-tables-snapshot-required`. Reconnect with the same verified
identity and Session lock to replace those resources. A snapshot cannot
repair a malformed command or supply a missing command prerequisite.

The command-storage format changes when its durable representation changes.
The Node verifies the command schema and immutable migration ledger.
An unsupported earlier format, a newer format or an inconsistent migration
record blocks opening the database. A changed authored binding selects its
own storage. Each supported SQL step must preserve the original command and
any outstanding prerequisites. It commits with its ledger entry even when
pending work is offline or paused. If a retained command still requires an
upload that the new runtime cannot perform, opening reports
`node-storage-upgrade-upload-pending`. Use a runtime that supports the stored
format to finish the upload and submit the command. The failed upgrade leaves
the original intact. Opening that file still requires a compatible migration.
Delivery resumes from saved progress when pushing is enabled. Framework
authors edit the current Drizzle tables and append
`{ id, name, sql }` to the family’s `aggregateNodeDatabase` or
`serviceNodeDatabase` declaration. Existing applications use the same worker entry.

ServiceNode version 24 records the addressed Service position, its
`dispositionChainHash` and the complete execution outcome on the originating
submission. A pending command has SQL NULL for `disposition`, `result` and
`finalizedAt`. A completed JSON null is stored as the text `null`.
A refusal before admission keeps its own failure and no execution time.
Only the originating Node receives the private outcome with its push index.
Replacing selected resources preserves these fields on the original.

Version 23 can upgrade under the Node lease with pending originals, including
admitted commands still awaiting execution. If an original already has a
selected final, the old record lacks its complete execution evidence.
Opening reports `node-storage-upgrade-outcome-missing` with the affected push
index and keeps the database intact.

Discovery uses the `zerospin:connected-user` IndexedDB database.
The original SQLite file is scoped by the exact authenticated session key.
On local development endpoints, the authenticated ticket identifies the
accepted System history. An ordinary restart reuses the same file and producer.
When `zerospin dev --clean` explicitly replaced a previously verified history,
discovery selects a separate SQLite namespace before opening the old file. While
the CLI is starting, the browser retries ticket issuance until the local
System accepts its spec. The new producer starts from the fresh authenticated
baseline. Old files and tab journals remain associated with their original
history. If proof or a producer is missing, discovery preserves that work and
reports the failure.

Distinct runtimes contend for one lease per binding. An attachment that times
out reports `node-storage-owner-busy`. After the other owner releases the lease,
retry reopens the same storage. Databases from before stable session-key storage
remain a separate, explicit cutover. Standalone and Native sessions have their
own storage lifecycles.

## Lifecycle and failure reporting

Session telemetry collection is synchronous. The store coalesces snapshot
publication into a microtask. `flushOwn()` drains produced records synchronously
and `flush()` returns and clears the complete buffer. A pending publication reads
the latest buffer, so a flush cannot resurrect records.

The same store publishes `status` and `failure: IZerospinError | null`:

| Status         | Meaning                                                                        |
| -------------- | ------------------------------------------------------------------------------ |
| `idle`         | Constructed; lazy runtime acquisition alone does not initialize it             |
| `initializing` | Initialization is admitted and resources are being acquired                    |
| `ready`        | The session publishes a usable `initialized` capability                        |
| `disposed`     | Explicit disposal synchronously revoked capability; await disposal for cleanup |
| `failed`       | A terminal error fenced execution and permanently revoked this instance        |

`session.reportFailure({ origin: 'command', error })` accepts a recognized command
refusal and updates the latest failure without changing readiness. The framework
uses `{ origin: 'recovery', error }` for a nonterminal notice when connected
recovery may have lost or left local work unconfirmed, or when automatic standalone
replacement completed with `standalone-state-reset`.
`session.reportFailure({ origin: 'session', error })` accepts unknown errors,
fences execution and atomically publishes failed status, its error and null
initialized capability. Runtime reporting preserves the Effect Fail/Die
distinction and original Exit/Cause. Foreign values become `session-failed` with
bounded diagnostic cause; existing Zerospin fields are preserved.

Every occurrence publishes a fresh error instance. The first terminal occurrence
remains pinned through cleanup. A failed instance needs a fresh owner; ordinary
disposal/reinitialization waits for cleanup and preserves nonterminal failure.
Only a fresh instance starts with `failure: null`. Subscribe directly through
`store.subscribe((state, previous) => ...)`, release it with the owning lifetime,
and notify on a new nonnull failure reference when `status !== 'failed'`.
Mount this observer through initialization and recovery so startup notices are
observable; gate only session readers and command UI on readiness. Subscription
does not replay a current failure. Terminal React presentation
belongs to the nearest app error boundary.

The package's type exports include `IBrowserSession`,
`IBrowserSessionInitializeOptions`, `IStandaloneSessionInitialization`,
`ISessionStatus`,
`ISessionLifecycleState`, `ISessionFailureReport` and `ISessionFailureReporter`. Infer session types from
concrete definitions so owner names, model fields and command payloads remain
checked. The [package barrel](https://github.com/morgs32/zerospin/blob/main/packages/browser/src/index.ts)
and [instance types](https://github.com/morgs32/zerospin/blob/main/packages/browser/src/browserSession/types.ts)
define the complete surface.
