# Declaration lineage and storage

Read this when preserving command history, changing model versions, revoking an
actor capability, or planning a storage cutover. These are separate decisions.

## Ordinary payload lineage

Authored versions are positive safe integers. Each named declaration advances
independently; unchanged declarations keep their version inside a newer owner
release. Evaluate contract versions, owner releases, Service `canonical`
selection and release retirement independently.

For an existing contract, **using its matching upgrade constructor is mandatory**.
Import the exact previous declaration and upgrade it; do not copy its fields into
an independent `makeContract` with the same name and a larger number.
That produces disconnected declarations. The requirement applies when only an
operation definition, model binding or callback changes, even with an unchanged
payload. Models use `upgradeModel`; Actors use `upgradeActor({ from, ... })`. Use initial
constructors for genuinely new declarations. Any independent-history cutover
requires explicit authorization covering the affected stored history; a
pre-release label is not that authorization.

Each contract release owns complete singular portable facts: payload,
failures, result, read models, operations and external response codecs and declared read dependencies.
Aggregate, Service and Agent Release factories retain native declarations.
`makeSystemSpec` compiles their detached portable metadata after System validation
and contract-lineage finalization. Session locks carry owner and Actor versions, selected declarations, identity shape and protected field bindings.

Finish every upgrade before `makeSystem`. Successful composition finalizes the
entire participating `previous`/`next` graph; extending any of those shared nodes
later is refused, while reuse of the completed graph is valid. `makeSystemSpec`
automatically compiles all reachable own version specs, including historical
sources, intermediate codecs and descendants omitted from current release
bindings. In the portable SystemSpec, each owner stores full definitions once in
`modelVersions`, `contractVersions`, `actorVersions` and `agentVersions`. Release
maps bind models, Contracts and Actors by name and exact version. Contract
read projections carry model identity and selected field shapes without binding
the source model version. Agent schedules bind an exact model version. Mutation
operation metadata uses `{ modelName, version }`. Actor exposed-model projections stay inline because
limited views may differ under the same canonical model identity. The compiler
collects all reachable canonical models and rejects conflicting version facts;
receiving boundaries reject missing and mismatched references.

The returned SystemSpec has a canonical SHA-256 hash excluding its own hash field.
Hashing rejects non-JSON metadata. SystemSpec preserves every registered
release, each declared Aggregate predecessor and each Service's `canonical`
selection.

SystemRepo accepts or rejects that whole snapshot in one synchronous transaction,
comparing immutable owner-local model, Contract, Actor, Agent and release facts
against all retained snapshots. Omitted versions
remain protected by earlier snapshots. Startup and session-ticket issuance check
acceptance of the actual executing compiled hash; replay adds no comparison RPC.
Fresh commands require the exact version on their addressed release, even if an
older version remains in runtime lineage or compiled historical metadata. Existing
payload/adapter-output decoding, recorded authority and exact-model operation
checks still run. The hash does not fingerprint executable programs, guards,
codec transformations or adapters.

An ordinary upgrade records a parent edge. Each predecessor may have one next
version, and a lineage cannot repeat an integer version. Payload adapters convert
one edge at a time; the source payload and each adapted payload pass the
corresponding version's decoded-value schema. Omitted `up` creates a forward
identity step, which still validates the destination and can reject incompatible
history. It does not run a newly added codec's wire transformation. Supply an
adapter when the decoded value needs conversion. Missing reverse adapters refuse
reverse adaptation; no inverse is inferred. These are payload transformations,
not model-row migrations or a promise to support every historic release.

Omitted payload fields, models, operations, failures, result, guard and
program inherit from the canonical predecessor. Payload and model maps patch by
key, with `null` removing an entry. Operation maps keep omitted entries.
TypeScript checks inherited guards and programs against the resulting inputs
and result type. Pass the imported model from the contract's read declaration
to each read. If an upgrade replaces that declaration, update any inherited
callback that reads with the previous model. Use the executing contract's
injected recording operations for writes.

These browser-safe modules add a payload field, retain the result codec and
record the note using the new payload. Both versions use the same `note`
model with a `text` attribute.

`createNoteV1.ts`

```ts
import {
  defineAggregateContract,
  makeContract,
  modelId,
  primitives,
} from '@zerospin/sdk';
import { Effect, Schema } from 'effect';

import { noteModel } from './noteModel';
import { note } from './noteV1';

export const createNoteV1 = makeContract({
  definition: defineAggregateContract('createNote'),
  version: 1,
  payload: { id: modelId({ model: noteModel }), title: primitives.text() },
  result: Schema.String,
  operations: { create: note.operations.create },
  program: Effect.fn('createNoteV1')(function* ({ operations, payload }) {
    yield* operations.create({
      resourceId: payload.id,
      attributes: { text: payload.title },
    });
    return payload.title;
  }),
});
```

`createNoteV2.ts`

```ts
import { primitives, upgradeContract } from '@zerospin/sdk';
import { Effect } from 'effect';

import { createNoteV1 } from './createNoteV1';

export const createNoteV2 = upgradeContract({
  from: createNoteV1,
  version: 2,
  payload: { subtitle: primitives.text({ nullable: true }) },
  up: ({ payload }) => Effect.succeed({ ...payload, subtitle: null }),
  down: ({ payload }) =>
    Effect.succeed({ id: payload.id, title: payload.title }),
  program: Effect.fn('createNoteV2')(function* ({ operations, payload }) {
    const text =
      payload.subtitle === null
        ? payload.title
        : `${payload.title}: ${payload.subtitle}`;
    yield* operations.create({ resourceId: payload.id, attributes: { text } });
    return text;
  }),
});
```

Keep defining imports canonical. Creating the same predecessor independently
does not recreate its registered lineage. A V1 declaration file remaining on disk
does not make V1 supported after every registered release that reaches it is
removed. Preserve the original owner release until its retirement conditions are
established; retain every source version required by admitted commands in at
least one registered release's actual contract lineage.

## External request versions

Declare each external request version with its exact pure definition and
backend implementation. The definition owns the payload and response codecs.
Use `makeContinuation` with `continues` set to that exact definition. For a
command operation, use its exact destination contract. The operation registers
the continuation implicitly. A successor that withdraws the operation keeps the
implementation for replay. Give a replacement a distinct command name when
both implementations must coexist. Replay reads the admitted `{ payload, outcome }`
at the continuation's own position without reissuing the work.

## Models and exact bindings

`modelRef` references a stable `defineModel` identity and its prefixed `id`
contract. The selected owner's model registry binds the concrete referenced
version. A referenced model gaining a non-key attribute does not change that
relationship spec or force new versions of unchanged indirect models/contracts.
Changing the referenced key semantics, relationship destination, nullability or
relation settings remains an explicit schema change. Contract read projections
require the selected owner's model to retain each projected read shape; model
operations remain bound to exact owner versions.

`upgradeModel` retains model name/abbreviation, patches attributes, and
rechecks inherited or replaced indexes. Removing an indexed attribute requires
fixing that index. Rebind operation definitions to the new model and upgrade
contracts when their mutation or projected read requirements change. Then update
Actor databases and selections. Both families select canonical rows through `db`. A Session chooses from the Actor’s `exposedModels` and the active grants that fit those models.

In `upgradeActor`, omitted entries survive. Use `contracts: { sendMessage: null }` to close fresh calls through the Actor and retain its historical grant for replay. Adopt the new Actor through `upgradeAggregate` or `upgradeService`, naming one predecessor with `branchFrom` or `rebuildFrom`. Use `deprecatedContracts: ['sendMessage']` to publish planned retirement on a release. Use `endSupport: ['sendMessage']` on an owner upgrade once all fresh grants are removed and the release should stop replaying the command.

Ordinary command operation definitions retain the exact `defineAggregate` or `defineService`
object, explicit destination release version and exact claims-free ordinary
contract. Completed releases retain that owner definition as `definition`.
System construction and original preparation both resolve and check those objects;
portable family/name/version facts do not reconstruct authority. Rebind operation definitions
when changing a destination contract or release. Pure external definitions retain
payload and response codecs independently of provider code. Replace their
external operation definitions and the exact same-family backend implementation in the owner
release together; matching names cannot substitute for definition identity.

Removing access from a new actor does not remove the declarations in
still-supported old owner releases. Include those exact release/actor identities
and existing admitted instances in a security revocation rollout; verify both
fresh admission and later command refusal using the running definitions.

## Introduce and validate; consider promotion or retirement

Promotion is optional; the steps below describe it only when an adopted-history
source change is needed.

Follow the [System registry rule](../../zerospin-parallel-models/SKILL.md#system-registry-changes):
present exact before-and-after snippets and obtain the user's approval before
changing `system.ts`. The agent may then make the approved changes.

1. **Introduce the candidate without retiring the current release.** Compose a
   new Aggregate or Service owner release with the upgraded declarations and
   register both releases in `makeSystem`. For an Aggregate, name the earlier
   release with `branchFrom` or `rebuildFrom`. For a Service, keep the existing
   `canonical` value while validating the candidate.
   Preserve every exact destination release referenced by retained command
   operation definitions, and every historical contract/Actor version needed to interpret
   admitted commands. An unchanged declaration can be reused across releases.
2. **Verify the candidate against retained history.** Let its materializer consume
   the required finalized history prefix. Verify source codecs, adaptation paths,
   execution behavior and durable publication for existing instances. A fresh
   storage test cannot establish retained-history compatibility. Use the actual
   history frontier when comparing progress. Older registered releases also
   consume newer commands, so verify their reverse adaptation paths; unchanged
   payloads can use explicit identity `down` adapters. A caught-up resource view and
   publication of its evaluated history are distinct facts.
3. **Adopt the validated release in the intended exact session bindings.** For
   Service promotion, present the proposed `canonical` change for approval
   with the adopted position and the candidate's durable publication progress.
   `ServiceChain` reads its adopted prefix from the prior VersionChain until the
   new release publishes through that position. Verify replay completion and
   behavior against retained history.
4. **Present retirement evidence separately from adoption or promotion.**
   Present the proposed before-and-after omission for approval. Keep each
   Aggregate predecessor registered while a listed release names it. Establish
   which instances, admitted commands, Actors, Agents, pending deliveries,
   external operations and live consumers still require the release. Preserve historical contract
   versions in a registered release's reachable runtime lineage and any exact
   owner-release references that remain in use. Removing an original owner
   release can be safe when another registered release retains the needed
   lineage; merely retaining portable metadata or source files is insufficient.
   Check the proposed remaining registered graph and retained-history behavior
   before recommending removal.

`dispositionChainHash` commits `[previousHash, index, commandId, disposition]`
with `outcome._tag` as the disposition for each admitted command. Equality does not prove
equal result values, failure details, operations or resource state. Establish the
required validation criterion explicitly; hash agreement and progress alone do
not certify replay correctness.

## Storage decisions

Adding a model version does not migrate existing rows. Establish which owner
release/storage graph and browser database will use the declaration, and what
happens to retained history, pending commands and existing instances. Contract
payload adapters cannot repair an incompatible SQL schema. Do not compensate
for a missing upgrade edge by resetting storage or removing its historical
release; restore the required declaration support and verify the retained graph.

Apply the application's governing storage policy. Connected browser Nodes apply ordered SQL under the Node lease and preserve original submissions and producer progress. Block the upgrade if the new reader cannot honor an outstanding prerequisite. Incompatible backend and Native layouts require empty affected storage. Inventory the
affected stores and obtain the required reset authorization before destructive
work. Do not manufacture fallback decoders or row translations to bypass a
cutover. Existing application checks should establish the intended fresh-state
and retained-history behavior separately; typechecking alone proves neither.

See the Handbook on [versioning and deployment](https://github.com/morgs32/zerospin/blob/main/docs/content/handbook/versioning-and-deployment.md).

## Independent Agent declarations

An Agent release binds one exact owner name and version. Each entry in
`commandSchedules` names the Agent-only owner contract, its versioned model,
the fields visible to `dueAt({ row })` and the deadline function.
Assign the release directly to `aggregates[aggregateName].agents[agentName]`
or `services[serviceName].agents[agentName]`. Replace the entry with a higher
Agent version or remove it to retire the Agent. The owner can keep its existing
release if it supports every granted contract. Registering a contract alone grants
no System permission.

Portable `agentVersions` remains scoped to the owner name. Each Agent spec
retains its exact `ownerReleaseVersion` and `commandSchedules`. Each schedule
binds the contract version, model name and version, and projected fields. SystemSpec acceptance checks immutable retained
version facts independently of the active Agent selection.

A replacement installs a fresh projected snapshot, processing position and
deadlines together. The new installation uses a fresh producer sequence. Removal
and replacement discard local pending work. An in-flight push can reach the
Chain before activation changes. Previously admitted commands still execute.
Keep obligations that must survive replacement in the owner's models.
See [Agent initialization and retirement](https://github.com/morgs32/zerospin/blob/main/docs/content/handbook/checkpointed-agent-initialization.md).
Any storage reset requires separate approval.
