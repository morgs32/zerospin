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
import { defineModel } from '@zerospin/sdk/browser';

export const noteModel = defineModel({ name: 'note', abbreviation: 'nte' });
```

```ts title="src/noteV1.ts"
import { makeModel, primitives } from '@zerospin/sdk/browser';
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
} from '@zerospin/sdk/browser';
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

Grant ordinary contracts through `actors[name].contracts`. Authenticated Actors
validate claims against the Actor's identity. System grants require claims-free
contracts. External implementations belong only in the owner's `external` map.

The owner combines explicit `contracts` entries with these grants and external
implementations in its execution inventory. A name must resolve to one canonical
object per release. Registration alone grants no permission to invoke it.

## Agent-only contracts

Register a scheduled command in the owner's `contracts` map. Pass the unversioned
model identity to the [Agent contract factory](/reference/sdk#contract-authoring)
as `resource`. Its abbreviation types `payload.resourceId`. The other payload
field, `dueAt`, records the original scheduled time even if execution runs late.
Only an Agent with a [matching schedule](/reference/sdk#agent-command-schedules)
can submit a fresh command. Actor and System grants, recorded command
destinations and continuation branches cannot use this contract.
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
singular payload shape, claims, failures, result, readable models, operations,
external response codecs and declared read dependencies. Runtime `previous`/`next` and executable callback
bodies are not serialized. An upgrade changes the declaration; payload adapters
validate the source and every intermediate decoded value during replay. Ordinary
upgrades inherit omitted declaration fields and patch payload/model maps by key
(`null` removes a field). Omitted `up` declares an identity step whose source
and destination codecs still run; supply an adapter when values must change.
An ordinary `down` adapter is explicit on each edge. Retained command
bytes and recorded model operations are not rewritten.

Each external request version pairs an exact pure definition with a backend
implementation. The pinned emitting release interprets the first observation
and encodes the selected ordinary continuation's payload. Version that ordinary
contract and declare payload adapters when the admitted shape changes.
[External work](/handbook/external-work)

Declare upgrades before composing the System. `makeSystem` finalizes the reachable
lineage, and `makeSystemSpec` includes each reachable version's own metadata in the
whole SystemSpec accepted by SystemRepo. Contract read models bind versions in
the owner's `modelVersions`; mutation metadata references `{ modelName, version }`
instead of repeating full models. These portable references do not replace native
model or operation capabilities. New commands still require the exact
version registered on their addressed aggregate/service release. A historical
codec appearing in SystemSpec does not expose it through an Actor or session or
support fresh commands. Replay preserves its decoding and authority checks
without a per-command spec comparison.

## Record operations and return the domain result

The program receives recording methods matching its named operation map. Calling one creates a lazy Effect; yielding it constructs, validates, snapshots and records one deferred description. Return only the domain result. The checked `contract.evaluate(input)` method runs its guard and program, validates the whole batch and result, and returns `{ operations, result }` without applying writes. The owning workflow encodes the result before applying the complete batch in its transaction. Ordinary contract guards, programs, and the capabilities they call must complete synchronously. If evaluation suspends, it fails with `program-must-be-synchronous` and the command's model changes roll back.

Guards and programs receive both the original decoded `command` and the
`payload` adapted to the executing contract. The original command retains its
source `contractVersion` and its actual lifecycle shape: a session submission
does not yet have the IDs assigned during admission. Narrow known source
payloads with `Schema.is(contract.knownCommandSchema)(command)`; a future
version unknown to this declaration has an unknown payload. Direct
`contract.evaluate` takes the command and derives the adapted payload; its
caller-supplied input does not establish admission or authorization.

| Work                                | Construct                                                                |
| ----------------------------------- | ------------------------------------------------------------------------ |
| Read state or perform a guard check | `yield* db.findFirst(model, options)` inside `Effect.gen` or `Effect.fn` |
| Record one resource operation       | `yield* operations.createNote({ resourceId, attributes })`               |
| Return without mutations            | `return result`                                                          |
| Order operation phases              | Yield recording methods in the required order                            |
| Record operations for each item     | A sequential `for...of` loop yielding a recording method                 |

`models` grants read access independently from mutation permission. Declare `operations: { createNote: note.operations.create }` and add entries for other permitted operations. The note example grants create permission and needs no database reads. Reading a model does not grant permission to mutate it; declaring its operation definition does not grant reads. An omitted operation map supplies no recording methods. Guards receive no recording methods.

Keep callback return types inferred so the factory can check the domain result. Omit `result` only when the returned result is `undefined`; its retained wire value is then `null`. Ordinary upgrades inherit omitted operations and result codecs; explicitly supplied map entries replace matching keys. A failure escaping evaluation discards the complete batch. Retrying the complete evaluation starts with a fresh collector. Reads observe pre-application state throughout evaluation.

Every model operation definition exposes a bidirectional `.schema` codec and a `.make` constructor. Use `.schema` when decoding or encoding an individual portable operation; use the contract's derived `operationsSchema` for its permitted batch. Decoding restores the exact canonical model or external-contract reference. Local names such as `createNote` are never wire identities.

## Put business checks at the right boundary

The contract's `guard` receives its declared models through a read-only database and may reject an invalid operation. Declare failures explicitly, for example `failures: { invalidMove: ContractError.schema({ code: 'invalid-move' }) }`, then fail with the supplied constructor: `yield* failures.invalidMove.make({ extra: null })`.

Browser validation makes the interface responsive, but a browser claim or local row does not authorize a server write. Actor and aggregate guards enforce access and current authoritative domain state. A game move should validate the old board and turn; a cart mutation should validate the authenticated shopper's ownership. Read [actors and authorization](/handbook/actors-and-authorization).

## Check shared writes before the extension

For every Actor, including `system`, the shared guard and program read only
selected rows and the fields listed in the contract's `models`. A direct call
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
its own declared canonical fields and operations. For a repository transfer,
the Actor guard checks source administration and destination permission.
The shared contract validates the visible repository. The extension moves
ownership, and the [committed projection](/handbook/selected-views) removes
the repository from the former owner's view.

A selection refusal or extension refusal rolls back both batches and
discards outgoing work. The Version Repo commits the failed `outcome` and
advances its checkpoint so the next admitted command can run.

## Record outgoing work from the same program

The ordinary program may declare model, command and same-family pure external
operations in one ordered batch. Browser staging validates all entries and applies
only model operations, preserving original sparse indexes and inverse undo order.
It creates no destination command IDs or external requests. Original canonical
execution alone prepares complete outgoing intents and commits them with local
model changes, encoded result and `outcome`. Failure retains no successful output
or dispatchable work. Replay, additional parallel releases and optimistic rebasing
never produce fresh outbound work. The receiving Chain assigns an ordinary command ID on first admission. A retry uses the same source operation position and frozen input to recover that assignment.

`makeCommandOperation({ destination: { service: ownerDefinition, version: 1 }, contract })`
records an exact claims-free ordinary command in the same System. Aggregate
references use `{ aggregate: ownerDefinition, version: 1 }` and require an
`aggregateId` when recording. Use the exact browser-safe owner definition retained
by the release and exact completed contract object in that release's `actors.system.contracts`. Composition and original preparation verify that binding. Durable destination admission is separate from
its execution and retained `outcome`.

Declare provider work with browser-safe `defineAggregateExternalContract` or
`defineServiceExternalContract`. The pure definition owns the payload and response codecs
and `.externalOperation`. The backend consumes the same object with
`makeExternalContract({ definition, request, onSuccess, onFailure })`. Keep provider callbacks, credentials, Layers and recorded continuation
models outside browser modules. Each emitted definition must resolve to its exact
same-family implementation in the originating release's `external` map; Actor
claims checks inspect that resolved implementation.

A recorded command runs with the destination System Actor’s selections and guards.
The destination Chain records `kind: 'actor'`, `actorName: 'system'`, the granted
Actor version and `origin: 'recorded'`. A follow-up declared on a branch records
`kind: 'continuation'` and requires its own entry in the owner’s contract inventory. Read [external work](/handbook/external-work)
for request, continuation and recovery boundaries.
