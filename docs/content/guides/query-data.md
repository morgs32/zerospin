---
title: Query reactive application data
description: Read the actor's local selected view with typed relational queries and explicit reactive keys.
order: 5
---

## Prerequisites

Use an initialized React session from [React and Next.js](/guides/react-and-nextjs). Its release must declare the queried model versions, and its backend actor must select the rows your UI needs. Zerospin queries run against the local SQLite projection, not an HTTP endpoint on each render.

For the following component, use the `gameSessionDefinition` and `game` definitions from `examples/tic-tac-toe/src`. This component receives the current game's resource ID from its owner.

## Read one row and present the outcome

```tsx title="src/GameStatus.tsx — in the Tic Tac Toe app"
import { useLiveQuery } from '@zerospin/react';
import { useSession } from '@zerospin/react';
import { gameSessionDefinition } from './gameSessionDefinition';
import { outcome, turn } from './gameV1';

export function GameStatus(props: { gameId: `gam_${string}` }) {
  const { gameId } = props;
  const session = useSession(gameSessionDefinition);
  const { data: game } = useLiveQuery({
    session,
    key: gameId,
    query: (db, gameId) =>
      db.findFirst(db.models.game, { where: { id: { eq: gameId } } }),
  });
  if (game === undefined) return <p>Start a game to create the board.</p>;
  const result = outcome(game.board);
  return <p>{result === 'playing' ? `${turn(game.board)}'s turn` : result}</p>;
}
```

`findFirst` produces a row or `undefined`; `findMany` produces a collection.
Ordinary rows contain authored attributes and `id`, `createdAt` and `updatedAt`.
Full [Aggregate subscription reads](/reference/sdk#read-an-aggregate-subscription)
return the source Aggregate ID alongside a resource that also includes
`modelName` and `version`.

Queries decode JSON attributes through their authored codecs, including selected
columns and nested relations. Invalid selected JSON fails the query.
Use stored row fields in filters and ordering. Contract reads and portable read
requests also validate column, filter and order names against the bound model
table, including relations.

In a trusted backend, use [named release reads](/reference/sdk#release-api-reads)
such as `yield* api.getServiceApi(marketplaceV1).queries.findQuoteProducts({ productIds })`.

For a local System harness, build a selection with `makeQueryDbVersion({ models })`
and `findFirst` or `findMany`. Pass the selection to
`harness.systemApi.executeAggregateQuery` or `harness.systemApi.executeServiceQuery`
to read committed rows from the addressed release. That release must match the
declarations for the root model and every relation the selection or filter
traverses. Actor selections accept `findMany(model, options?)` with
complete rows and optional `where`, `orderBy`, `limit`, or `offset`. Published
selected resources reconstruct the bound `modelName` and `version`.
A [scheduling hook](/reference/sdk#schedule-commands-from-evaluated-hooks) declares the
specific fields it reads from each committed row.

`db.findFirstOrThrow` fails with `sdk.RowNotFound.make()` when the row is missing. Use `db.findFirst` when absence is an ordinary empty state and the view should keep watching. Mount the reader inside `SessionReady` after the Session initializes. An uncaught query failure reaches the nearest React error boundary as the original value and sibling components keep using the Session. Resetting the boundary retries the read.

## Type a row with selected relations

Use `ISessionModelRow` to describe a row passed to another component. The
session definition supplies the model versions, and the options match the
query's selected columns and relations.

```ts title="Shopping cart with items"
import type { ISessionModelRow } from '@zerospin/browser/ISessionModelRow';
import type { shopperSessionDefinition } from './shopperSessionDefinition';

type ICartWithItems = ISessionModelRow<
  typeof shopperSessionDefinition,
  'cart',
  { with: { items: true } }
>;
```

Omit the options for the base row. When using `findFirst`, handle a missing row
before passing it to a component. Relation filters retain query nullability.

## Use keys when the query input changes

The callback's identity is not the query invalidation contract. Supply `key` for a changing filter, search term, resource ID, or sort choice. `useLiveQuery` compares key values and rebuilds the query when that value or its initialized database changes. Capturing a changing prop in a new callback alone does not rebuild it.

For multiple values, use a small key object with the values the query actually consumes. Avoid including unrelated UI state; it rebuilds the query unnecessarily. For a fixed query, omit `key`:

```tsx title="Shopping ProductList — inside the component"
const catalogSession = useSession(catalogSessionDefinition);
const { data: products } = useLiveQuery({
  session: catalogSession,
  query: db => db.findMany(db.models.product),
});
```

Here `catalogSessionDefinition` is imported directly from `src/zerospin/catalogSessionDefinition.ts` in Shopping. The [full product list](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/components/ProductList.tsx) shows its route and component context.

## Let committed data drive the UI

`useLiveQuery` infers dependencies from the `db.findFirst`,
`db.findFirstOrThrow` and `db.findMany` Effects that actually run. In
`GameStatus`, a write to another game's row leaves the query alone. A
missing game still records the ID filter, so inserting the requested game
reruns the query. Each successful read replaces its dependencies, including
when a different key or branch changes which reads run.

After the outer transaction commits, a match on either the old or new row
reruns the query synchronously. That covers updates entering or leaving a
filter, inserts and deletes. Equality filters can combine fields and use
`AND`, `OR` and `NOT`. Ranges and relations watch the participating models
more broadly. Rolled-back writes trigger no reread.

When an Aggregate or Service session installs a complete Node view, it
compares the previous visible rows with the rows visible after replaying
uncovered local commands. Confirming an unchanged optimistic result causes
no extra read. A refusal that changes a matching row updates the query.

The returned `updatedAt` is a query update timestamp. Use the Actor's selected
resources to follow domain state. For the command's original execution,
read `outcome` in [private command history](/handbook/sessions-and-synchronization#read-private-command-history).

## Query only the actor's selected data

A typed model in the release does not imply that every server row exists locally. Shopping’s Marketplace `catalog` Actor grants no commands. Its read-only Catalog Session selects the product model. The User Aggregate supplies the cart, items and purchases. The Promotion Service selects the shopper’s own reservations.

Likewise, a QRK account view should select that account's pages, and a Red Rope Parking member view should select that member's allowed data. A missing row can mean it is outside the selected view, rather than absent from the whole backend. Broaden the actor's explicit selection when the product needs more data; a browser query cannot bypass authorization.

## Check the behavior

Use the existing example checks, then verify that a command updates the matching query, a changed key reads the new row, and an empty selection renders an intentional empty state. Test identity/selection boundaries with existing backend or contract checks.

Continue with [Write commands](/guides/write-commands), [Shared services](/guides/shared-services), and the [React reference](/reference/react).
