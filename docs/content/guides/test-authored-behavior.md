---
title: Test authored behavior
description: Execute commands, query disposable SQLite and test Agent schedules with a controlled clock in the Node-only System harness.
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

This example assumes a Promotion Service that reserves for ten minutes
and an [Agent schedule](/reference/sdk#agent-command-schedules) for
`expireReservation`. The imports follow Shopping’s layout.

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
      kind: 'actor',
      actorName: 'system',
      actorVersion: promotionServiceReleaseV1.actors.system.version,
      origin: 'system',
      serviceName: promotionServiceReleaseV1.name,
      serviceVersion: promotionServiceReleaseV1.version,
      commandName: 'reservePromotion',
      contractVersion:
        promotionServiceReleaseV1.actors.system.contracts.reservePromotion.version,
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

A System command requires an exact `release.actors.system.contracts` grant. Session commands
carry `actorName`, `actorVersion`, captured `claims`, `nodeId`, `sessionName` and
`pushIndex`. The harness validates the Actor grant, runs Actor guards and
scopes reads to the Actor’s selected rows and exposed columns. Exercise
external continuations through emitted work and `flush()`.

To test Agent admission directly, call `harness.push()` with `kind: 'agent'`,
the owner name and version, the Aggregate ID when applicable, `agentName`,
`agentVersion`, a stable
command `id`, the scheduled `commandName` and `contractVersion`, and
`payload: { resourceId, dueAt }`. Omit claims. Start `pushIndex` at 1 for
each Agent installation. A rejected submission leaves that position available.
An admitted business refusal consumes the position. Retrying the same command
with its original ID returns its retained result or failure without running
the program again. The owner uses the contract’s own read permissions.

Direct pushes supply a command explicitly. To test whether a committed row
actually schedules it, [control time and flush](#control-time-and-external-services).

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
  claims: {
    aggregateId,
    identity: { userId: aggregateId },
    claims: {},
    projection: {},
    identityBindings: shopperSessionDefinition.identityBindings,
  },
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
const db = sdk.makeQueryDbVersion(release);
const cart = yield* harness.systemApi.executeAggregateQuery({
  aggregateName: release.name,
  aggregateVersion: release.version,
  aggregateId,
  query: db.findFirst(cartV1, { where: { id: { eq: 'crt_one' } }, with: { items: true } }),
});
```

Pass the release to include its subscriptions in the query. Passing only
`release.models` limits the query to models the release owns.

On `outcome._tag === 'Success'`, the addressed Aggregate's model changes
are committed and immediately readable. Here `outcome.success` is `null`.
An authored business rejection returns `outcome._tag === 'Failure'` and
`outcome.failure`. Both branches include `outcome.finalizedAt`. Admission
refusals fail the Effect. Call `flush()` separately when the test needs the effects of
emitted commands, external work or scheduled Agent commands.

## Test a reminder across a settings change

For the [reminder example](/guides/server-and-external-work#schedule-a-reminder),
supply a test provider that records reminder IDs. Disable notifications
before the deadline, advance the test clock past it, enable notifications
and call `harness.flush()`. Query the reminder and check that `notifyAt` is
still `null` and the provider received no request. Push the old Agent command
directly to exercise a delivery already in flight and check the same facts.

For an eligible reminder, advance past the scheduled time and flush. Check
the provider ID, the owner’s `sentAt` and the cleared deadline. A second
command with the same payload and a fresh producer position must leave those
facts unchanged. Retrying the same command ID would only check duplicate
handling.

## Control time and external services

`harness.flush()` runs queued work and due Agent commands until nothing is
runnable at the current time. The harness projects committed owner rows.
For each due occurrence it queues a command for the exact Agent-only
contract with the resource ID and original deadline. The harness assigns a command ID before
owner execution. The Agent makes no optimistic changes and receives no
execution callback.

To test a [live schedule failure](/handbook/checkpointed-agent-initialization#recover-from-interrupted-delivery),
make `dueAt` throw after a successful import. Push another owner command
and flush again. The affected Agent keeps its earlier deadlines and never
retries the callback. Other Agents still observe the new command.
A failure during initial import leaves that Agent without a schedule.

Provide the same test Clock around the complete program. Advance it explicitly
and flush again. For a late alarm, advance past the deadline and check that
the owner received the original `dueAt`. A flush never advances time. If
work exceeds 1,000 executions, the harness reports `system-harness-work-limit`
with pending-work information.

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
The factory receives `executeServiceQuery` and `getServiceApi`. Call
`api.getServiceApi(release).actors.system().createProduct(product)` to
exercise the same named Service command as a seed. The harness checks the
registered release and exposes only System grants. Each invocation yields
a local `ICommandOutcome`, including any finalized business refusal. The
harness keeps no Chain history. The provider request and
recorded continuation still use the real declared codecs and programs. A real
network provider supplied by an application retains its real side effects, so
choose deterministic services deliberately.

## Dispose the complete scope and retain proof limits

Keep construction, commands, queries and provider work inside `Effect.scoped`.
Scope exit closes every database and application Layer. Supply IDs for direct pushes. The harness assigns IDs for queued commands. Application services supplied to a harness are available inside that harness.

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
