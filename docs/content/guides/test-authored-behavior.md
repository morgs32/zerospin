---
title: Test authored behavior
description: Execute real commands, query disposable SQLite, and control providers and Agent callbacks and pending wakes with the Node-only System harness.
order: 14
---

## Choose the behavior to prove

Call the contract's `evaluate(...)` directly for a unit test of its decision.
For example, after a winning X move, Tic-Tac-Toe's `playX` emits a board update
and zero requests for a computer move. The test can check those operations
as soon as evaluation returns.

Use `makeSystemHarness` from `@zerospin/sdk/testing` in your application's Node
tests when the assertion depends on what a registered command writes or what
its follow-up work does. In Tic-Tac-Toe, `harness.push(...)` plays X and
`harness.systemApi.executeAggregateQuery(...)` reads the updated board from disposable SQLite. Calling
`harness.flush()` runs the computer move with a test provider that chooses the
center square. A second query sees both moves. Both tests live with the
[Tic-Tac-Toe example](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/tests/computer-move.spec.ts).

## Execute a command and query its owner

This example uses Shopping's existing `system` and Promotion Service release.
Resolve the local imports from the Shopping source directory:

```ts
import * as sdk from '@zerospin/sdk';
import { makeSystemHarness } from '@zerospin/sdk/testing';
import { Effect } from 'effect';
import { TestClock } from 'effect/testing';
import { system } from './zerospin/system';
import { promotionReservationV1 } from './zerospin/services/promotion/models/promotionReservation/PromotionReservationV1';
import { promotionServiceReleaseV1 } from './zerospin/services/promotion/promotionServiceReleaseV1';

const reservation = await Effect.runPromise(
  Effect.gen(function* () {
    const harness = yield* makeSystemHarness({ system });
    const db = sdk.makeQueryDbVersion({
      models: promotionServiceReleaseV1.models,
    });
    yield* harness.push({
      id: 'cmd_reserve_one',
      kind: 'system',
      serviceName: promotionServiceReleaseV1.name,
      serviceVersion: promotionServiceReleaseV1.version,
      commandName: 'reservePromotion',
      contractVersion:
        promotionServiceReleaseV1.system.reservePromotion.version,
      payload: {
        id: 'prv_one',
        aggregateId: 'user_one',
        cartId: 'crt_one',
      },
    });
    yield* harness.flush();

    yield* TestClock.adjust('10 minutes');
    yield* harness.flush();

    return yield* harness.systemApi.executeServiceQuery({
      serviceName: promotionServiceReleaseV1.name,
      serviceVersion: promotionServiceReleaseV1.version,
      query: db.findFirst(promotionReservationV1, {
        where: { id: { eq: 'prv_one' } },
      }),
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(TestClock.layer()),
  ),
);

// reservation?.status === 'released'
```

`push(command)` executes that exact command and returns its decoded authored
result. A rejected command fails with its native contract failure. Emitted
command and external operations become runnable only after the model transaction
commits. Supply a stable `id` for the occurrence. These local executions do not
retain Chain history or prove distributed admission and duplicate recovery.

A complete System command must select an exact `release.system` grant. `push`
also accepts Actor and Agent commands. Actor commands carry `actorName`,
`actorVersion`, captured `claims`, `nodeId`, `sessionName` and `pushIndex`; the
harness validates the exact Actor grant, runs owner guards with those claims and
scopes contract reads to the Actor's selected rows and exposed columns. Agent
commands carry the producing Agent's name, version and `pushIndex` and require its exact grant. Agent and System evaluation use
canonical reads restricted by the contract's declared models. Direct external
commands are refused; exercise their continuations through emitted work and
`flush()`. Authentication and distributed admission need their runtime checks.

Pass a model read description to `harness.systemApi.executeServiceQuery` with
the Service name and version. For an Aggregate, pass its name, version and ID
to `harness.systemApi.executeAggregateQuery`. Both methods read committed
model rows, including rows outside an Actor's selections. Reading leaves
queued work pending until the test calls `flush()`.

```ts
import { purchaseV1 } from './zerospin/aggregates/user/models/purchase/PurchaseV1';

const userDb = sdk.makeQueryDbVersion({
  models: userAggregateReleaseV1.models,
});
const purchase = yield* harness.systemApi.executeAggregateQuery({
  aggregateName: userAggregateReleaseV1.name,
  aggregateVersion: userAggregateReleaseV1.version,
  aggregateId: 'user_one',
  query: userDb.findFirst(purchaseV1, {
    where: { id: { eq: 'pur_one' } },
  }),
});
```

Here `userAggregateReleaseV1` is Shopping's
[registered User release](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/userAggregateReleaseV1.ts).
Query rows contain authored attributes and `id`, `createdAt` and `updatedAt`;
complete resource envelope identity is described in [models and IDs](/handbook/models-and-ids).

## Await a command from an Aggregate Actor session

Use the app's session definition and an authenticated claims fixture. The harness
opens the addressed Aggregate release, checks the Actor's grants, and runs its
authorizer with the supplied identity.

```ts
import { executeAggregateSessionCommand } from '@zerospin/sdk/testing';
import { cartV1 } from './zerospin/aggregates/user/models/cart/CartV1';
import { userAggregateReleaseV3 } from './zerospin/aggregates/user/userAggregateReleaseV3';
import { shopperSessionDefinition } from './zerospin/shopperSessionDefinition';

const aggregateId = 'user_one';
const session = yield* harness.openAggregateSession({
  definition: shopperSessionDefinition,
  aggregateId,
  claims: { userId: aggregateId, aggregateId },
});
const outcome = yield* executeAggregateSessionCommand({
  session,
  contractName: 'addToCart',
  payload: {
    newCartId: 'crt_one',
    newCartItemId: 'cit_one',
    product: { id: 'prd_one', name: 'T-shirt', price: 2000 },
    quantity: 2,
  },
});

const release = userAggregateReleaseV3;
const db = sdk.makeQueryDbVersion({ models: release.models });
const cart = yield* harness.systemApi.executeAggregateQuery({
  aggregateName: release.name,
  aggregateVersion: release.version,
  aggregateId,
  query: db.findFirst(cartV1, { where: { id: { eq: 'crt_one' } }, with: { items: true } }),
});
```

On `outcome.result._tag === 'Success'`, the addressed Aggregate's model
changes are committed and immediately readable. An authored business rejection
returns an `outcome` with `result._tag === 'Failure'`. Admission refusals fail
the Effect. Call `flush()` separately when the test needs the effects of
emitted commands, external work, or due Agent wakes.

## Control time and external services

`flush()` runs queued operations and due wakes for the Agents registered in
each Aggregate and Service's `agents` map until nothing is runnable at the
current time. A wake evaluates its granted contract against the Agent’s selected resources before admission. The contract must support this local evaluation without `command.id`. The harness assigns the command ID when it admits the queued Agent push. It never advances the clock. Provide the same test Clock around
the complete program, advance it explicitly, then flush again. One flush is
limited to 1,000 executions; nonsettling application work reports
`system-harness-work-limit` with pending-work information.

Shopping's User releases supply `ShoppingProvidersLive` for deterministic
payment and shipping. The harness runs the declared Marketplace read directly.

```ts
const harness = yield* makeSystemHarness({ system });
```

In [Shopping's checkout tests](https://github.com/morgs32/zerospin/blob/main/examples/shopping/tests/system.spec.ts),
`harness.flush()` runs `serviceApis.marketplace.findQuoteProducts` against
committed Products and executes the ordinary continuation. Query the committed
Purchase and PurchaseItem rows through `harness.systemApi` to check the subtotal,
names and prices independently of the cart preview. No quote client or backend
credentials are needed.

Use the optional `layer` factory to replace a provider, as in the
[payment decline and uncertainty tests](https://github.com/morgs32/zerospin/blob/main/examples/shopping/tests/promotion-checkout.spec.ts).
The factory receives `executeServiceQuery` and
`executeServiceCommand(release, { contractName, payload })`. The command method accepts only the exact registered
release's `system` grants and returns
`outcome: { result: Success | Failure, finalizedAt }` directly; business Failure
remains outcome data. It uses the same typed preparation as the administrative
SystemApi. These are local execution results, without retained Chain history. The provider request and
recorded continuation still use the real declared codecs and programs. A real
network provider supplied by an application retains its real side effects, so
choose deterministic services deliberately.

## Dispose the complete scope and retain proof limits

Keep construction, commands, queries and provider work inside `Effect.scoped`.
Scope exit closes every database and application Layer. The harness assigns command IDs on admission to each Aggregate or Service. Application services supplied to a harness are available inside that harness.

The harness assumes framework delivery and persistence work. It does not run
Workers, Durable Objects, Chains, browser sessions, SharedWorkers, Native hosts,
authentication, recovery or cross-release replay. It does not prove their
transaction, acknowledgement, restart or lifetime behavior. Model changes still
come from command execution, never query-side population or repair.

For this repository's existing runner and ownership rules, read the
[operational test instructions](https://github.com/morgs32/zerospin/blob/main/tests/README.md).
The [SDK reference](/reference/sdk#test-authored-behavior) links the public
entrypoint; [external work](/handbook/external-work) explains provider uncertainty
and continuation boundaries.
