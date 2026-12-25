---
title: Run server commands and external work
description: Keep trusted endpoints and provider effects on the backend, with retained identities and replay-safe continuations.
order: 9
---

## Prerequisites

Understand [command completion](/guides/write-commands) and [contracts](/handbook/contracts-and-operations). You need a backend owner/actor, an application server endpoint for trusted requests where necessary, and provider services supplied through the release's Layer. This guide follows Tic Tac Toe's backend opponent and Shopping's checkout/payment flow.

## Execute administrative commands

Keep the Instance secret on the backend. For a trusted provisioning command,
choose the release and supply every required field in its System grant.

```ts
import { makeSystemApi } from '@zerospin/sdk/server';

const api = makeSystemApi({ url, secretKey });
const marketplace = api.getServiceApi(marketplaceServiceReleaseV1);
const outcome = yield* marketplace.actors.system().createProduct({
  id: 'prd_one',
  name: 'T-shirt',
  description: 'Classic cotton tee',
  price: 2000,
});
if (outcome.result._tag === 'Failure') return yield* Effect.fail(outcome.result.failure);
```

To act for a member, first authenticate the user in your application. Bind
the Team ID separately and assert only the facts the Actor declares. In Team
Chatroom the verified user ID supplies `senderUserId`.

```ts
const team = api.getAggregateApi(teamV1, teamId);
const member = team.actors.member({ identity: { userId }, claims: {} });
const sent = yield* member.sendMessage({ messageId, body, attachments });
if (sent.result._tag === 'Failure') return yield* Effect.fail(sent.result.failure);
const files = yield* team.queries.welcomeAttachments({ messageId });
```

Check each attachment’s status in the read result. Keep `messageId` stable
if you need to repeat a send after losing the reply. See [direct command
outcomes](/reference/sdk#trusted-direct-commands). [Scheduled commands](/reference/sdk#agent-command-schedules)
require Agent-only contracts.

## Schedule a reminder

Start with an owner command that writes the next deadline. For example, a
task reminder depends on the task’s due date and the recipient’s notification
settings. Give each reminder its own stable ID and a nullable `notifyAt`.
When either input changes, the owner command reads both rows and updates
the affected reminders in the same transaction. The Agent only needs the
resulting timestamp.

Suppose notifications are disabled at 09:00 and enabled again at 11:00.
The disable command clears `notifyAt`. On enable, only restore times after
11:00. Store the enable time so a later edit cannot reinstate the missed
10:00 reminder. Use the same rule whenever the task changes.

```ts
const notifyAt =
  settings.enabled &&
  reminder.status === 'pending' &&
  proposedTime > settings.enabledAt
    ? proposedTime
    : null;

yield* operations.updateReminder({
  resourceId: reminder.id,
  attributes: { notifyAt },
});
```

Register `sendReminderV1` in the owner’s `contracts` and use this entry
in the Agent’s [commandSchedules](/reference/sdk#agent-command-schedules).

```ts
commandSchedules: {
  sendReminder: {
    contract: sendReminderV1,
    model: reminderV1,
    fields: ['notifyAt'],
    dueAt: ({ row }) => row.notifyAt,
  },
},
```

A delivery can already be in flight when the user disables notifications.
In `sendReminderV1`, load the reminder by `payload.resourceId` and recheck
the settings, pending status, exact `notifyAt === payload.dueAt` and current
time. A missed 10:00 command arriving at 11:05 must leave the reminder
unchanged. A late command for a continuously enabled recipient can still run.

For a once-only reminder, commit the transition to `sending`, clear
`notifyAt` and record the external request in the same owner command.
A second delivery sees `sending` and skips the request. Use the reminder ID
as the provider idempotency key across retries. On confirmed success the
continuation records `sentAt` and marks the reminder `sent`. Keep that fact
through Agent replacement. If the provider response is uncertain, reconcile
the same request before deciding whether another attempt is safe.

## Send an ordinary command to another release

When an ordinary program needs another release in the same System to do work,
declare a `makeCommandOperation` in its `operations` map. In Shopping, the
`user` Aggregate needs the `promotion` Service's decision before starting
payment. The `promotion@1` release grants its claims-free `commitPromotion`
contract in `actors.system.contracts`. The sending User release registers
`applyPromotionCommitmentV1` in `contracts` so either outcome can continue checkout.

```ts
const commitSelectedPromotion = sdk.makeCommandOperation({
  destination: { service: promotionService, version: 1 },
  contract: commitPromotion,
  onSuccess: {
    contract: applyPromotionCommitmentV1,
    payload: ({ payload: { id, ...purchase }, success }) =>
      Effect.succeed({
        ...purchase,
        reservationId: id,
        committed:
          success.reservationId === id &&
          success.purchaseId === purchase.purchaseId &&
          success.status === 'committed',
      }),
  },
  onFailure: {
    contract: applyPromotionCommitmentV1,
    payload: ({ payload: { id, ...purchase } }) =>
      Effect.succeed({ ...purchase, reservationId: id, committed: false }),
  },
});
```

Declare the operation as `operations: { commitPromotion: commitSelectedPromotion }`
alongside the other operations on `applyPurchaseQuote`. Once it has
checked the quote and found a selected reservation, the program yields this Effect.

```ts
operations.commitPromotion({
  payload: {
    id: purchase.reservationId,
    aggregateId,
    cartId: purchase.cartId,
    purchaseId: purchase.id,
  },
});
```

Original execution in `AggregateVersionRepo` commits the valid quote with one
outgoing `commitPromotion` operation. Promotion’s ServiceChain assigns a command ID
when it appends the operation and records its `serviceIndex` against the source
AggregateChain, parent `aggregateIndex` and `operationIndex` in the same transaction.
If the reply is lost, AggregateChain resends the frozen input. ServiceChain reads
the command at the mapped index, checks the input and returns the original ID
and index. AggregateChain checks that ID against the command evaluated by Promotion’s
addressed ServiceVersionRepo before using its `outcome`.

| What happens                                                                                      | What checkout does                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ServiceVersionRepo finalizes Success                                                              | `onSuccess` maps the decoded decision and the frozen payload into `applyPromotionCommitment`. That command checks the current cart, purchase and reservation before queuing payment.                      |
| ServiceVersionRepo finalizes Failure after admission, for example because the reservation expired | `onFailure` maps the frozen payload to `committed: false`. For the matching preparing purchase, `applyPromotionCommitment` records refusal and requests release of the reservation. Payment never starts. |
| ServiceChain refuses admission terminally                                                         | AggregateChain logs the refusal and consumes the pending operation. Neither continuation runs because Promotion produced no execution `outcome`.                                                          |

The [Shopping quote program](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/applyPurchaseQuoteV1.ts) and
[commitment continuation](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/applyPromotionCommitmentV1.ts) show both sides of checkout.

## Share the ordinary program and separate provider code

One ordinary program records model, command and same-family pure external
operations during both optimistic and canonical evaluation. Browser staging
validates the complete batch and applies only model operations. It creates no
destination command IDs and invokes no provider. Original canonical execution
prepares the outgoing intents and commits them with local changes and `outcome`.

Import ordinary constructors, `makeCommandOperation`, owner definitions and pure
external definitions from `@zerospin/sdk/browser`. Backend implementations use
`makeExternalContract({ definition, request, onSuccess, onFailure })` from `@zerospin/sdk`. Keep provider Layers, bindings, secrets, owner
authentication and continuation implementations in the backend graph.

## Schedule work in the ordinary move program

Tic Tac Toe registers the same `playX` object in its browser session, backend
actor; the owner derives its ordinary inventory from that Actor grant. Its existing move guard validates the current selected game.
The ordinary program records the X update and an O request while the game remains
in play. These fields belong directly to that contract:

```ts
result: Schema.Null,
operations: {
  updateGame: game.operations.update,
  playO: playExternalOMoveDefinitionV1.externalOperation,
},
program: Effect.fn('playX.program')(function* ({ payload, operations }) {
  const board = payload.board.slice(0, payload.square) + 'X' +
    payload.board.slice(payload.square + 1);
  yield* operations.updateGame({ resourceId: payload.id, attributes: { board } });
  if (outcome(board) === 'playing') {
    yield* operations.playO({ payload: { id: payload.id, board } });
  }
  return null;
}),
```

The [ordinary move](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playXV1.ts)
imports only the [pure external definition](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playExternalOMoveDefinitionV1.ts),
which owns name, version, payload, response codec and the exact emission descriptor.
The backend [O implementation](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playExternalOMoveV1.ts)
consumes that same definition and supplies the provider request and two branches.
Both branches use the same [ordinary continuation](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/applyComputerMoveV1.ts).
Each branch maps its response or failure to the continuation payload synchronously.
The owner release resolves exact definition identity before preparing work.
The recording accepts payload alone. In the backend `request`, use the
top-level `aggregateId` for the owning Aggregate instance instead of copying
that address into the payload. Completed games record no O request. An escaping
failure rolls back the entire source transaction.

## Provide the external dependency

The example's provider is a small Effect service:

```ts title="src/chooseComputerMove.ts"
import { Context, Effect, Layer } from 'effect';

export class ChooseComputerMove extends Context.Service<
  ChooseComputerMove,
  (board: string, aggregateId: string) => Effect.Effect<number>
>()('ChooseComputerMove') {}

export const deterministicComputerMove = Layer.succeed(
  ChooseComputerMove,
  board => Effect.succeed(board.indexOf('.')),
);
```

The external request resolves that service; `makeAggregate` supplies its Layer. A real provider replaces that dependency, and its external response codec must describe the actual response. The success builder puts the square and frozen board in the `recordComputerMove` command. Its program checks the current board before applying the move. Replay consumes the admitted `recordComputerMove` payload through the receiving release's ordinary contract.

Use this same separation for payment and shipping. Network I/O must happen outside the synchronous model transaction. The continuation checks evidence and emits owner-local operations; a stale response cannot blindly overwrite newer state.

## Follow checkout through its domain state

Shopping stages an ordinary authenticated user-aggregate `checkout({ cartId, purchaseId, reservationId })`. The shared program creates a preparing purchase, freezes product IDs and quantities in purchase items, and links the cart to that purchase. That same program records `getExternalPurchaseQuoteDefinitionV1.externalOperation` alongside those model writes. It does not charge prices supplied by the browser.

The backend [`getExternalPurchaseQuoteV1`](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/getExternalPurchaseQuoteV1.ts)
binds `serviceApis: { marketplace: { release: marketplaceServiceReleaseV1, methods: ['findQuoteProducts'] } }`.
Its request calls `serviceApis.marketplace.findQuoteProducts({ productIds })`
in the same Instance without acquiring a System client or credentials. The request
retries only `service-api-read-failed`, at most twice, 250 ms apart.
`quotePurchase` prices the frozen lines from the returned products.

The first recorded observation determines the ordinary `applyPurchaseQuote`
payload. A quoted response supplies the quote. A typed refusal also selects
`onSuccess`, with `quote: null`. A request failure selects `onFailure` with
`quote: null`. Both branches preserve the original snapshot. Neither the
continuation nor replay reads Marketplace again.

`applyPurchaseQuoteV1` rejects stale observations. For the matching preparing
purchase it checks line identities, product IDs, quantities, nonnegative prices
and the safe subtotal before recording prices. A selected reservation takes
the commitment path above. Otherwise the command queues `processExternalPayment`
immediately. An unusable quote records `refused` and leaves the cart editable
without starting payment.

The existing payment request runs outside the transaction with the retained key `shopping:<aggregateId>:<purchaseId>:payment`. The request release maps a usable payment response into `applyPaymentObservation` and a request failure into `markPaymentForReconciliation`. Both commands check the current cart pointer and pending purchase against their own admitted payloads. A paid outcome and clearing that cart's items commit together. Decline preserves the cart; uncertain payment records `needs_reconciliation` and keeps it locked. A new checkout cannot bypass that uncertainty.

The button renders one cart query including its items and `checkoutPurchase`. The pointer remains after settlement, preserving the final outcome without component state, timers or subscriptions. Staging commits the prediction locally and attempts a best-effort journal write. Read the purchase status to determine whether payment completed.

Shipping retains purchase, label and refresh-sequence identities independently. Paid purchases alone can request tracking work; repeated work coalesces and stale observations fail their checks. The payment and carrier implementations are deterministic examples, not real provider integrations.

## Retry the same intent after an uncertain response

The session owns command handoff and reconciliation. Applications do not create a new command merely because an acknowledgement has not arrived. The purchase ID is generated once per checkout click and retained in the original command payload.

External requests can repeat during recovery. Provider idempotency keys must remain stable, and the provider must honor them. Zerospin's replay discipline does not make an arbitrary payment API exactly once. Quote refusals and payment outcomes are retained domain state, while genuine command refusals use the session notification layer.

## Check the behavior

Use Shopping's existing scoped source checks and [authored-behavior tests](/guides/test-authored-behavior)
for frozen checkout, quote validation, decline, payment uncertainty, recorded
responses and tracking refusal. Use Workerd checks for durable delivery and
recovery. Tic Tac Toe's existing
harness cases exercise the opponent continuation and Actor-selected reads/guards;
they do not prove closed-tab recovery.

See [External work](/handbook/external-work), [Failures and recovery](/handbook/failures-and-recovery), and the [SDK reference](/reference/sdk).
