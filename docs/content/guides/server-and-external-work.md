---
title: Run server commands and external work
description: Keep trusted endpoints and provider effects on the backend, with retained identities and replay-safe continuations.
order: 9
---

## Prerequisites

Understand [command completion](/guides/write-commands) and [contracts](/handbook/contracts-and-operations). You need a backend owner/actor, an application server endpoint for trusted requests where necessary, and provider services supplied through the release's Layer. This guide follows a reservation command between Services and the backend opponent in Tic Tac Toe.

## Execute administrative commands

Keep the Instance secret on the backend. For a trusted provisioning command,
choose the release and supply every required field in its System grant.

```ts
import { makeSystemApi } from '@zerospin/sdk/server';

const api = makeSystemApi({ url, secretKey });
const marketplace = api.getServiceApi(marketplaceServiceReleaseV1);
const outcome = yield* marketplace.createProduct({
  id: 'prd_one',
  name: 'T-shirt',
  description: 'Classic cotton tee',
  price: 2000,
});
if (outcome._tag === 'Failure') return yield* Effect.fail(outcome.failure);
```

To act for a member, first authenticate the user in your application. Bind
the Team ID separately and assert only the facts the Actor declares. In Team
Chatroom the verified user ID supplies `senderUserId`.

```ts
const team = api.getAggregateApi(teamV1, teamId);
const member = team.actors.member({ identity: { userId }, claims: {} });
const sent = yield* member.sendMessage({ messageId, body, attachments });
if (sent._tag === 'Failure') return yield* Effect.fail(sent.failure);
const files = yield* team.queries.welcomeAttachments({ messageId });
```

Check each attachment’s status in the read result. Keep `messageId` stable
if you need to repeat a send after losing the reply. See [direct command
outcomes](/reference/sdk#trusted-direct-commands). [Scheduled commands](/reference/sdk#schedule-commands-from-evaluated-hooks) use a grant on the hook that schedules them.

## Schedule a reminder

Start with an owner command that writes the next deadline. For example, a
task reminder depends on the task’s due date and the recipient’s notification
settings. Give each reminder its own stable ID and a nullable `notifyAt`.
When either input changes, the owner command reads both rows and updates
the affected reminders in the same transaction. The owner hook reads the resulting timestamp.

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

Grant `sendReminderV1` in the release’s `scheduledContracts`. In its `onEvaluatedCommand` hook, compare the updated reminder’s deadline with the pending duty implied by that evaluation. Schedule the reminder with its stable key and exact deadline, or cancel that same key.

```ts
const key = `reminder/${reminder.id}`;
if (reminder.notifyAt === null) {
  yield* cancelScheduledCommand(key);
} else {
  yield* scheduleCommand(sendReminderV1, {
    key,
    at: reminder.notifyAt,
    payload: { resourceId: reminder.id, dueAt: reminder.notifyAt },
  });
}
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
across dispatcher changes. If the provider response is uncertain, reconcile
the same request before deciding whether another attempt is safe.

## Send an ordinary command to another release

A sending Service asks `reservations@2` to confirm a reservation. It
records the reply in its own `confirmationV1` model. The destination grants
`confirmReservation` in the release’s `contracts`. Use the exact Service
definition and contract object from that release.

The [Chain delivery fixture](https://github.com/morgs32/zerospin/blob/main/packages/system-worker/tests/chain-command-delivery/completeReservationV1.ts)
uses `0` for an unconfirmed reservation. Its private continuation receives its
own admitted `commandId` and the frozen `reservationId` and `expiresAt` from the
outgoing payload. The destination's `Schema.NumberFromString` result gives
`outcome.success` type `number`. The continuation writes the local confirmation.

```ts
import * as sdk from '@zerospin/sdk';
import { makeContinuation } from '@zerospin/sdk/server';

export const completeReservation = makeContinuation({
  definition: sdk.defineServiceContract('completeReservation'),
  version: 1,
  continues: confirmReservation,
  models: {},
  operations: { create: confirmationV1.operations.create },
  program: ({ payload, outcome, operations }) =>
    operations.create({
      resourceId: `cnf_${payload.reservationId}`,
      attributes: {
        expiresAt: outcome._tag === 'Success' ? outcome.success : 0,
      },
    }),
});
```

Declare the operation on the server. The `continuation` entry registers
`completeReservation` in the emitting release's execution inventory. Keep the
continuation out of `contracts`, Actor grants and schedules. To use a sending
contract in a browser Session, put the operation in the ordinary contract's
server-only extension.

```ts
const reserve = sdk.makeCommandOperation({
  destination: { service: reservationService, version: 2 },
  contract: confirmReservation,
  continuation: completeReservation,
});
```

Bind the operation to the sending contract's server-only extension, then
register the extension under `dispatchWithContinuation` in the sending Service's
`extensions` map. The ordinary contract supplies the input used by the extension.

```ts
import { makeServiceContractExtension } from '@zerospin/sdk/server';

export const dispatchWithContinuationExtension = makeServiceContractExtension(
  dispatchWithContinuation,
  {
    models: {},
    operations: { reserve },
    program: ({ payload, operations }) => operations.reserve({ payload }),
  },
);
```

For an Aggregate destination, use
`destination: { aggregate: definition, version }` and supply `aggregateId`
alongside `payload`. The continuation's definition belongs to the **sending**
family in either case.

| Destination evidence                                                     | What the continuation receives                                                                                    |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| Original execution succeeds                                              | `outcome.success` and `outcome.finalizedAt`                                                                       |
| Original execution fails, for example with `reservation-confirm-refused` | Recognized `outcome.failure` and `outcome.finalizedAt`                                                            |
| The destination proves it refused this operation before admission        | `{ _tag: 'AdmissionRefused' }`. There is no destination command ID, position or finalization time.                |
| The reply is lost, stale or conflicting                                  | Delivery stays pending. The source retries the same operation. No continuation runs while admission is uncertain. |

If the application needs to distinguish refusal from execution failure,
branch on `outcome._tag` before reading the corresponding fields. The fixture
uses the same local value for both. A guard failure in the **sending** command
leaves no operation to settle.

See [recorded delivery recovery](/handbook/command-lifecycle#follow-a-result-or-a-recorded-command)
for the evidence the source Chain checks before admitting the continuation.

## Share the ordinary program and separate provider code

One ordinary program records model, command and same-family pure external
operations during both optimistic and canonical evaluation. Browser staging
validates the complete batch and applies only model operations. It creates no
destination command IDs and invokes no provider. Original canonical execution
prepares the outgoing intents and commits them with local changes and `outcome`.

Import ordinary constructors, `makeCommandOperation`, owner definitions and pure
external definitions from `@zerospin/sdk`. Backend implementations use
`makeExternalContract({ definition, request, continuation })` from
`@zerospin/sdk/server`. Keep provider Layers, bindings, secrets, owner
authentication and external continuations in the backend graph.

## Schedule work in the ordinary move program

Tic Tac Toe uses the same `playX` object in its browser Session and backend
Actor. The owner derives its ordinary inventory from that Actor grant. Its existing move guard validates the current selected game.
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
consumes that same definition. Its `request` takes the owning `aggregateId`
from the execution context. The recorded `payload` contains the game ID and
board after X's move.

```ts
import { makeExternalContract } from '@zerospin/sdk/server';

export const playExternalOMoveV1 = makeExternalContract({
  definition: playExternalOMoveDefinitionV1,
  request: ({ aggregateId, payload }) =>
    ChooseComputerMove.use(choose => choose(payload.board, aggregateId)),
  continuation: applyComputerMoveV1,
});
```

Register `external: { playExternalOMove: playExternalOMoveV1 }` on the
[Game release](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/gameAggregateReleaseV1.ts).
The implementation registers `applyComputerMoveV1` through its `continuation`
field. The pure definition and `playX` stay browser-safe.

## Provide the external dependency

The example supplies `ChooseComputerMove` through the Game release's Layer.

```ts title="src/chooseComputerMove.ts"
import { Context, Effect, Layer } from 'effect';

export class ChooseComputerMove extends Context.Service<
  ChooseComputerMove,
  (board: string, aggregateId: string) => Effect.Effect<number>
>()('ChooseComputerMove') {}

export const deterministicComputerMove = Layer.succeed(
  ChooseComputerMove,
  board => {
    const moveIndex = board.indexOf('.');
    return Effect.logInfo('Computer move selected').pipe(
      Effect.annotateLogs({ moveIndex }),
      Effect.as(moveIndex),
    );
  },
);
```

Import `game` and `turn` from `gameV1` and `isValidMove` from its defining module.
The [computer move continuation](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/applyComputerMoveV1.ts)
uses `continues: playExternalOMoveDefinitionV1`. The definition's `Schema.Int`
response makes `outcome.success` a number. The other case carries an
`IExternalRequestFailure`. Both carry `outcome.recordedAt`.

```ts
import { makeContinuation } from '@zerospin/sdk/server';

export const applyComputerMoveV1 = makeContinuation({
  definition: sdk.defineAggregateContract('applyComputerMove'),
  version: 1,
  continues: playExternalOMoveDefinitionV1,
  models: {
    game: {
      model: game,
      fields: ['createdAt', 'updatedAt', 'board', 'computerMoveFailure'],
    },
  },
  failures: {
    invalidMove: sdk.ContractError.schema({ code: 'invalid-move' }),
  },
  operations: { updateGame: game.operations.update },
  program: Effect.fn('applyComputerMove.program')(function* (props) {
    const { payload, outcome, db, operations, failures } = props;
    const current = yield* db.findFirst(game, {
      where: { id: { eq: payload.id } },
    });
    if (
      current === undefined ||
      current.board !== payload.board ||
      turn(current.board) !== 'O' ||
      (outcome._tag === 'Success' &&
        !isValidMove(
          current.board,
          { board: payload.board, square: outcome.success },
          'O',
        ))
    ) {
      return yield* failures.invalidMove.make({ extra: null });
    }
    if (outcome._tag === 'Failure') {
      return yield* operations.updateGame({
        resourceId: payload.id,
        attributes: { computerMoveFailure: outcome.failure.message },
      });
    }
    const square = outcome.success;
    const board =
      payload.board.slice(0, square) + 'O' + payload.board.slice(square + 1);
    yield* operations.updateGame({
      resourceId: payload.id,
      attributes: { board, computerMoveFailure: null },
    });
  }),
});
```

The program reads the current game at the continuation's own position.
A stale board fails with `invalid-move` and leaves the game unchanged.
A request failure on a matching board records the failure message. A valid
move updates the board and clears the message. The continuation and any
extension can record only local model operations.

## Retry the same intent after an uncertain response

After an uncertain Session handoff, let the Session retry its original
submission. For a recorded command, the source Chain retries the same frozen
input at the same operation position. A new direct call can admit a new command.

A provider can finish before its reply is lost. Reuse a stable business key
from the frozen request and require the provider to honor it across retries.
For a payment, a valid decline is a response. A request failure can leave the
charge uncertain. Record that uncertainty locally and reconcile the same key
before attempting another charge.

## Check the behavior

Use [authored-behavior tests](/guides/test-authored-behavior) to run `playX`,
flush the queued O request and read the game. Check the board, a request
failure and a stale move separately. For durable recovery, interrupt delivery
after destination admission and again after the source saves the settlement.
Check the original destination ID, one continuation at its own position and
one local model effect. Rebuild the release and check that replay makes no
provider call.

See [External work](/handbook/external-work), [Failures and recovery](/handbook/failures-and-recovery), and the [SDK reference](/reference/sdk).
