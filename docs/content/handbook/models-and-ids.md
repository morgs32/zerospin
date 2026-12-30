---
title: Models and IDs
description: Declare versioned resource shapes, references, and typed IDs used by commands and local queries.
order: 3
---

## A model describes a resource

Use `defineModel` for the stable model name and abbreviation, and `makeModel` for its versioned attributes. A model is an executable declaration shared by contracts, the server, and browser sessions.

```ts title="src/gameV1.ts"
import {
  defineModel,
  makeModel,
  primitives,
} from '@zerospin/sdk';

export const game = makeModel({
  definition: defineModel({ name: 'game', abbreviation: 'gam' }),
  version: 1,
  attributes: {
    board: primitives.text(),
    turn: primitives.enum({ values: ['X', 'O'] }),
    outcome: primitives.enum({ values: ['playing', 'X', 'O', 'draw'] }),
  },
  indexes: [],
});
```

The framework reserves `id`, `modelName`, `version`, `createdAt` and `updatedAt`;
do not redeclare them as authored attributes. Stored model rows and relational
query results contain authored attributes plus `id`, `createdAt` and `updatedAt`.
`modelName` and `version` belong to the bound model and complete resource
envelopes used by seeds, snapshots, backups and operation inverses. They are not
SQL columns and cannot appear in row filters, ordering or indexes. Resource
codecs validate that complete identity before installation and reconstruct it
for export. Create operations provide attributes and a resource ID.

Primitive descriptors determine runtime validation and storage encoding.
Declare nullability and defaults using each primitive's options.

## Preserve JSON model values

Use a deterministic codec for `primitives.json({ schema })`. Each newly
authored JSON value must survive `decode(encode(value))` with the same structure.
Array order matters even if the schema declares a looser equivalence. Two
`Date` instances representing the same instant compare equal. Normalize values
before recording an operation if a guard or query should see the normalized form.

On create, Core checks every JSON attribute. On update, it checks only the
attributes left after applying the mask and removing `undefined`. Move and
delete never invoke the encoder. Core encodes each written JSON value once,
checks its round trip and uses the same JSON string in SQLite and the retained
operation. A release evaluating a command for the first time during replay
performs the same checks.

Restoring that release’s committed output starts with an existing encoding.
The release validates the recorded values and writes the original JSON strings.
Publishers validate exposed fields and subscribers check them independently.
A subscriber compares decoded values and keeps the received encoding when it
writes. Projections, branch copies, snapshots and optimistic undo also preserve
existing encodings. See [command execution and recovery](/handbook/command-lifecycle#execute-the-oldest-pending-original)
for which failures advance the release and which stop it.

## Choose a local reference or a typed ID

Use `modelRef({ model, relation, inverse })` for a local relationship. Each
Aggregate release, Service release and standalone definition must declare a
version of both models. For example, [Shopping's Cart Item](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/models/cartItem/CartItemV1.ts)
references its Cart through `cartId`. The owner database, standalone tab replica
and durable standalone database enforce this relationship with SQLite foreign
keys. A non-null `cartId` must
identify an existing Cart. Remove or move its items before deleting that Cart.
A refused standalone stage leaves the tab's rows and pending originals unchanged.

A connected Session can expose `cartId` even when the Cart is outside the
[Actor's selected view](/handbook/selected-views#references-in-a-partial-view).
The owner checks the stored reference during command execution.

Use `modelId({ model })` when an ID can stand alone. The same Cart Item stores
`productId` using the Product ID prefix. The marketplace owns Product, so the
Cart can store that ID without a local Product model or row. Use
`primitives.id({ abbreviation })` for other prefixed IDs.

## Generate and retain IDs

Resource IDs start with the model abbreviation, for example `gam_...`. Generate one using the initialized session's ID helper when the user creates a new resource:

```ts
import { makeAggregateSessionModelId } from '@zerospin/sdk';
import { useSession } from '@zerospin/react';
import { gameSessionDefinition } from './gameSessionDefinition';
import { game } from './gameV1';

export function useNewGameId() {
  const session = useSession(gameSessionDefinition);
  return () => makeAggregateSessionModelId({ session, model: game });
}
```

The helper uses the session's private runtime and returns the typed ID synchronously. A service uses `makeServiceSessionModelId({ session, model })`. Generate an ID once for the user's intended creation and retain it through retries; generating a fresh ID on every retry can create a second resource.

If your domain already has a stable unprefixed identifier, use `prefixId(model, suffix)`:

```ts
import { prefixId } from '@zerospin/sdk';
import { game } from './gameV1';

const gameId = prefixId(game, 'example-game'); // gam_example-game
```

Team Chatroom uses the Clerk user ID as the stable suffix for a Team membership. Both `addTeamMember` and `removeTeamMember` derive the row ID inside the contract with `prefixId(membershipV1, userId)`. Adding the same person twice and removing them once addresses the same membership.

`prefixId` throws when the suffix already starts with that model's prefix. `makeId(model)` is an Effect for backend or general Effect code and requires `CuidFactory`; a live session can run it through `runSync` when appropriate. Do not obtain IDs by reaching into an exposed runtime: sessions do not expose one.

## Query against model declarations

An Actor release captures a whole-row selection with `db.findMany(itemV1, options)` on a `makeQueryDbVersion({ models })` database. An [Agent schedule](/reference/sdk#agent-command-schedules) names a registered model and the specific fields its deadline calculation needs.

Contract and extension programs pass the same imported declaration to their scoped read-only `db` using `db.findFirst(model, options)`, `db.findFirstOrThrow(model, options)` or `db.findMany(model, options)`. These scoped methods return synchronous Effects. For a missing row, the optional read succeeds with `undefined` and the required read fails with `sdk.RowNotFound.make()`. Declare `failures: { rowNotFound: sdk.RowNotFound }` in a contract that propagates this refusal. `findMany` returns an array.

React reads the initialized session's projection using [`useLiveQuery`](/reference/react#uselivequery). That projection contains the actor's selected data, so a row absent in the browser may be outside its selection rather than globally absent. Authoritative guards must consult authoritative data for ownership or uniqueness decisions.

## Evolve a shape deliberately

`upgradeModel({ from: previous, version, attributes })` declares a new version with an attribute patch and optional index changes. A `null` patch entry removes an existing attribute; it is not a nullable column declaration. Keep one authored version per file and import the exact declaration at use sites.

Model upgrades are domain version declarations. They do not give application permission to preserve deprecated framework tables or bypass storage resets during this pre-release period. See [versioning and deployment](/handbook/versioning-and-deployment) before changing persisted schemas.

Use `IInferResource<typeof game>` for a resource type rather than hand-writing an interface that can drift from the declaration. The [SDK reference](/reference/sdk#model-and-query-authoring) describes the related inference helpers.
