---
title: Contracts and operations
description: Describe validated commands with named operation methods, Effect programs, typed results, and declared business failures.
order: 4
---

## A contract is your write API

A contract release declares a command name, payload shape, read-model scope, named operation definitions, guard, Effect program, optional result codec, and business failures. The browser can evaluate a canonical contract for optimistic state; the server evaluates it in the authoritative owner context.

Put every business input in `payload`, including named IDs such as `purchaseId`.
Declare readable models in `models`, then query the current row explicitly and
check existence, ownership and eligibility during evaluation. A command has no
generic resource subject. `resourceId` identifies the resource affected by a recorded model
operation, as in the create below.

This small feature creates a note and returns its ID. Keep the model and contract declarations in separate files:

```ts title="src/noteModel.ts"
import { defineModel } from '@zerospin/sdk';

export const noteModel = defineModel({ name: 'note', abbreviation: 'nte' });
```

```ts title="src/noteV1.ts"
import { makeModel, primitives } from '@zerospin/sdk';
import { noteModel } from './noteModel';

export const note = makeModel({
  definition: noteModel,
  version: 1,
  attributes: { text: primitives.text() },
  indexes: [],
});
```

```ts title="src/createNoteV1.ts"
import {
  defineAggregateContract,
  makeContract,
  modelId,
  primitives,
} from '@zerospin/sdk';
import { Effect, Schema } from 'effect';
import { noteModel } from './noteModel';
import { note } from './noteV1';

export const createNote = makeContract({
  definition: defineAggregateContract('createNote'),
  version: 1,
  operations: { createNote: note.operations.create },
  payload: {
    id: modelId({ model: noteModel }),
    text: primitives.text(),
  },
  result: Schema.Struct({ noteId: Schema.String }),
  program: Effect.fn('createNote.program')(function* ({
    payload,
    operations,
  }) {
    yield* operations.createNote({
      resourceId: payload.id,
      attributes: { text: payload.text },
    });
    return { noteId: payload.id };
  }),
});
```

This example teaches the program shape. A production owner adds its actor and authorization rules; the [first-feature guide](/guides/build-first-feature) does that for the game.

Declare authenticated grants in `actors[name].contracts`. Keep verified
identity and claims in the Actor's authorization policy and guards. To declare
an explicit trusted grant for the same command, put the same canonical object
in the [owner release's `contracts` map](/handbook/releases-and-systems#releases-compose-executable-declarations).
Put external implementations in the owner's `external` map.

An ordinary command or its server-only extension can declare an operation
that names a private continuation. Only the declaring operation can issue
its continuation when the recorded work settles.

## Agent-only contracts

Pass the unversioned model identity to the
[Agent contract factory](/reference/sdk#contract-authoring) as `resource`.
When creating the owner release, register the resulting command in the
`contracts` input. `makeAggregate` and `makeService` put the implementation
in `release.scheduled` based on its resource binding. Later releases inherit that
registration and can change it through the [`scheduled` patch](/reference/sdk#owner-and-actor-authoring).
The resource's abbreviation types `payload.resourceId`. The other payload field,
`dueAt`, records the original scheduled time even if execution runs late.
Only an Agent with a [matching schedule](/reference/sdk#agent-command-schedules)
can submit a fresh command.
The owner declares its own reads, operations and dependencies. For example,
the owner can recheck whether a reservation has already been purchased and
return `{ released: false }` under its result codec or report a declared failure.

The portable contract carries the resource name and abbreviation in
`agentResource`. Changing either, or switching between ordinary and Agent-only
invocation, requires a new command name. Agent-only upgrades preserve both
payload fields in either direction. Every release evaluates its own program
when replaying an admitted command.

## Version identity and historical decoding

Each contract release owns complete immutable portable metadata: its name/version,
singular payload shape, failures, result, readable models, operations,
external response codecs and declared read dependencies. Runtime `previous`/`next` and executable callback
bodies are not serialized. An upgrade changes the declaration; payload adapters
validate the source and every intermediate decoded value during replay. Ordinary
upgrades inherit omitted declaration fields and patch payload/model maps by key
(`null` removes a field). Omitted `up` declares an identity step whose source
and destination codecs still run; supply an adapter when values must change.
An ordinary `down` adapter is explicit on each edge. Retained command
bytes and recorded model operations are not rewritten.

Each external request version pairs an exact pure definition with a backend
implementation. A continuation's `continues` identifies that exact definition
or the exact ordinary command version. Its codec derives the complete input from
the source.

Both `branchFrom` and `rebuildFrom` retain the predecessor's private continuation
implementation and the declaration that issued it. A successor can remove the
operation or its parent extension. The continuation stays in the portable
execution inventory with its original version and codecs. Fresh issuance still
requires the exact declaring operation on the emitting release.

The successor's `AggregateVersionRepo` or `ServiceVersionRepo` verifies the
original declaration from its own release lineage. It runs the private program
at the child's admitted position using the child's `commandId`, frozen operation
`payload` and typed `outcome`. A branch inherits writes through its resource
checkpoint and replays children after that checkpoint. A rebuild replays the
retained history. Replaying a child only applies its local model changes.
The [external work](/handbook/external-work) chapter describes the original
request and settlement.

Declare upgrades before composing the System. `makeSystem` and isolated owner
release builds finalize the executable lineage. `makeSystemSpec` includes each
reachable version's own metadata in the whole SystemSpec accepted by SystemRepo.
Contract read models bind versions in
the owner's `modelVersions`, including models available through subscriptions.
Only the framework can apply subscription updates. Authored operations can
write owned models. Mutation metadata references `{ modelName, version }`
instead of repeating full models. These portable references do not replace native
model or operation capabilities. For a [fresh authenticated call](/handbook/command-lifecycle#read-the-authority-of-an-admitted-command),
the addressed Actor’s active grant selects the contract and its payload codec.
A successor replaying an admitted command can also use that same Actor’s
deprecated grant. A grant on a different Actor cannot authorize either call.

## Record operations and return the domain result

The program receives recording methods matching its named operation map. Calling one creates a lazy Effect; yielding it constructs, validates, snapshots and records one deferred description. Return only the domain result. The checked `contract.evaluate(input)` method runs its guard and program, validates the whole batch and result, and returns `{ operations, result }` without applying writes. The owning workflow encodes the result before applying the complete batch in its transaction. Ordinary contract guards, programs, and the capabilities they call must complete synchronously. If evaluation suspends, it fails with `program-must-be-synchronous` and the command's model changes roll back.

Guards and programs receive the adapted `payload`, scoped `db` and
`failures`. Aggregates also receive `aggregateId`. Programs can record
`operations`. Shared callbacks cannot inspect the command, its `kind` or
the caller's claims. Direct
`contract.evaluate` takes the command and derives the adapted payload; its
caller-supplied input does not establish admission or authorization.

| Work                                | Construct                                                                |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Read state or perform a guard check | `yield* db.findFirst(model, options)` inside `Effect.gen` or `Effect.fn` |
| Record one resource operation       | `yield* operations.createNote({ resourceId, attributes })`               |
| Return early without mutations      | `return result` on a conditional path                                    |
| Order operation phases              | Yield recording methods in the required order                            |
| Record operations for each item     | A sequential `for...of` loop yielding a recording method                 |

`models` grants read access independently from mutation permission. Declare `operations: { createNote: note.operations.create }` and add entries for other permitted operations. The note example grants create permission and needs no database reads. Reading a model does not grant permission to mutate it; declaring its operation definition does not grant reads. An omitted operation map supplies no recording methods. Guards receive no recording methods.

Include a recording-method Effect in an ordinary shared program's inferred return type. An individual evaluation can return early with an empty batch. For a read-only action, declare a query. For a command whose work belongs entirely on the server, omit the shared program and bind a recording extension to the exact contract on its owner release.

Keep callback return types inferred so the factory can check the domain result. Omit `result` only when the returned result is `undefined`; its retained wire value is then `null`. Ordinary upgrades inherit omitted operations and result codecs; explicitly supplied map entries replace matching keys. A failure escaping evaluation discards the complete batch. Retrying the complete evaluation starts with a fresh collector. Reads observe pre-application state throughout evaluation.

Every model operation definition exposes a bidirectional `.schema` codec and a `.make` constructor. Use `.schema` when decoding or encoding an individual portable operation; use the contract's derived `operationsSchema` for its permitted batch. Decoding restores the exact canonical model or external-contract reference. Local names such as `createNote` are never wire identities.

## Put business checks at the right boundary

The contract's `guard` receives its declared models through a read-only database and may reject an invalid operation. Declare failures explicitly, for example `failures: { invalidMove: ContractError.schema({ code: 'invalid-move' }) }`, then fail with the supplied constructor: `yield* failures.invalidMove.make({ extra: null })`.

Browser validation makes the interface responsive, but a browser claim or local row does not authorize a server write. Actor guards enforce access against authoritative state. A game move should validate the old board and turn; a cart mutation should validate the authenticated shopper's ownership. Read [actors and authorization](/handbook/actors-and-authorization).

## Check shared writes before the extension

For every Actor, including `system`, the shared guard and program read only
selected rows and the fields listed in the contract's `models`. A Session
stages against its selected replica with earlier pending edits applied.
Authoritative execution applies contract read filters to the Actor's selection
after the selection's own ordering and limits. A direct call
to a Session-eligible command has the same limits. A direct-only command can
read a private model if the Actor selects it and the contract declares it.
Actor guards can read canonical rows within the Actor's `db`.

`AggregateVersionRepo` and `ServiceVersionRepo` check the rows written by the
shared program at two points inside the business savepoint.

1. Before applying any writes, check that each existing row to be updated,
   moved or deleted belongs to the Actor's selection. A hidden row and a
   missing row produce the same public `operation-row-not-found` failure.
2. After the whole shared batch, check every created, updated or moved row
   that still exists. A row may leave the selection temporarily between
   writes. Changing a relationship can also hide untouched rows.

Only then can a trusted extension run. It sees the shared writes and uses
its own declared canonical fields and operations. The extension keeps `commandId`
and the complete payload. It receives no claims or delivery metadata. For a repository transfer,
the Actor guard checks source administration and destination permission.
A transfer with no shared program leaves the repository visible and unchanged
while the Session has it pending. The extension reads the current owner and
moves the repository. The [committed projection](/handbook/selected-views)
removes the repository from the former owner's view. If the shared program also
renames the repository and records a notification, the extension reads the
renamed repository within the same savepoint.

A selection refusal or extension refusal rolls back both batches and
discards outgoing work. The Version Repo commits the failed `outcome` and
advances its checkpoint so the next admitted command can run.

## Record outgoing work from the same program

The ordinary program may declare model, command and same-family pure external
operations in one ordered batch. Browser staging validates all entries and applies
only model operations, preserving original sparse indexes and inverse undo order.
It creates no destination command IDs or external requests. Original canonical
execution alone prepares complete outgoing intents and commits them with local
model changes and `outcome`, including the encoded result in `outcome.success`.
Failure retains no successful output
or dispatchable work. Replay, additional parallel releases and optimistic rebasing
never produce fresh outbound work. The receiving Chain assigns an ordinary command ID on first admission. A retry uses the same source operation position and frozen input to recover that assignment.

`makeCommandOperation({ destination: { service: ownerDefinition, version: 1 }, contract })`
records an exact ordinary command in the same System. Aggregate
references use `{ aggregate: ownerDefinition, version: 1 }` and require an
`aggregateId` when recording. Use the exact browser-safe owner definition retained
by the release and exact completed contract object in that release’s `contracts`. Composition and original preparation verify that binding. Durable destination admission is separate from
its execution and retained `outcome`.

Declare provider work with browser-safe `defineAggregateExternalContract` or
`defineServiceExternalContract`. The pure definition owns the payload and response codecs
and `.externalOperation`. The backend consumes the same object with
`makeExternalContract({ definition, request, continuation })`. Keep provider
callbacks, credentials, Layers and external continuations outside browser modules. Each emitted definition must resolve to its exact
same-family implementation in the originating release's `external` map.

A recorded command uses the destination release’s trusted grant. The destination
Chain records `kind: 'system'`, `origin: 'recorded'`, the source address and
the exact operation position. An operation can name one private
`continuation`. Define it in the emitting family with `makeContinuation` from
`@zerospin/sdk/server`. If a browser-imported ordinary command needs the operation,
declare it in that command's server-only extension. The continuation program
can read and change local models only. An extension belongs on an ordinary
command. The admitted continuation has `kind: 'continuation'`, its own `id` and
`outcome`, and the original operation's `sourceIndex` and `operationIndex`.
Read [external work](/handbook/external-work)
for request, continuation and recovery boundaries.
