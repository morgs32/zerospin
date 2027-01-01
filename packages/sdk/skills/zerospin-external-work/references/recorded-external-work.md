# Recorded external work

Read this when adapting public operations, crossing owner boundaries, or choosing
provider retry and recovery behavior.

## Shared program and provider boundary

One ordinary program records its complete model, command and same-family external
batch. Both optimistic staging and original execution run that program once per
evaluation and check its declared result and failures. Actor commands read current
selected rows and exposed columns. Actor guards check caller-specific policy. A recorded
destination command uses the destination release’s trusted grant. The initiating Actor’s authority stays with its command. Reads never
observe model operations recorded earlier in the same batch.

Keep pure model/contract/owner/external definitions in browser-safe defining files.
Backend external implementations import those exact definitions and supply request
callbacks and a private continuation. The example combines the modules
for type checking. In the application, split them at the file comments and
import each declaration from its defining file. Provider authorization, bounded
retries and business idempotency remain application responsibilities.

```ts
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { Context, Effect, Schema } from 'effect';

// paymentV1.ts (browser-safe)
export const payment = sdk.defineModel({
  name: 'payment',
  abbreviation: 'pay',
});
export const paymentV1 = sdk.makeModel({
  definition: payment,
  version: 1,
  attributes: {
    requestKey: sdk.primitives.text(),
    total: sdk.primitives.integer(),
    state: sdk.primitives.text(),
    reference: sdk.primitives.text({ nullable: true }),
  },
  indexes: [],
});

// processExternalPaymentDefinitionV1.ts (browser-safe)
export const processExternalPaymentDefinitionV1 =
  sdk.defineServiceExternalContract({
    name: 'processExternalPayment',
    version: 1,
    payload: {
      id: sdk.modelId({ model: payment }),
      key: sdk.primitives.text(),
      total: sdk.primitives.integer(),
    },
    response: Schema.Struct({ key: Schema.String, reference: Schema.String }),
  });

// requestPaymentV1.ts (browser-safe)
export const requestPaymentV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('requestPayment'),
  version: 1,
  payload: processExternalPaymentDefinitionV1.payload,
  operations: {
    createPayment: paymentV1.operations.create,
    pay: processExternalPaymentDefinitionV1.externalOperation,
  },
  program: Effect.fn('requestPaymentV1.program')(function* ({
    payload,
    operations,
  }) {
    yield* operations.createPayment({
      resourceId: payload.id,
      attributes: {
        requestKey: payload.key,
        total: payload.total,
        state: 'pending',
        reference: null,
      },
    });
    yield* operations.pay({ payload });
  }),
});

// PaymentProvider.ts (backend only)

export class PaymentProvider extends Context.Service<
  PaymentProvider,
  {
    pay(input: { key: string; total: number }): Effect.Effect<
      {
        key: string;
        reference: string;
      },
      sdk.IAnyError
    >;
  }
>()('PaymentProvider') {}

// finishPaymentV1.ts (backend only)
import { makeContinuation } from '@zerospin/sdk/server';
export const finishPaymentV1 = makeContinuation({
  definition: sdk.defineServiceContract('finishPayment'),
  version: 1,
  continues: processExternalPaymentDefinitionV1,
  models: { payment: { model: paymentV1, fields: ['requestKey', 'state'] } },
  operations: { updatePayment: paymentV1.operations.update },
  program: ({ payload, outcome, db, operations }) =>
    Effect.gen(function* () {
      const current = yield* db.findFirst(paymentV1, {
        where: { id: { eq: payload.id } },
      });
      if (
        !current ||
        current.requestKey !== payload.key ||
        current.state !== 'pending'
      ) {
        return;
      }

      if (outcome._tag === 'Failure' || outcome.success.key !== payload.key) {
        return yield* operations.updatePayment({
          resourceId: payload.id,
          attributes: { state: 'needs_reconciliation' },
        });
      }
      yield* operations.updatePayment({
        resourceId: payload.id,
        attributes: { state: 'paid', reference: outcome.success.reference },
      });
    }),
});

// processExternalPaymentV1.ts (backend only)
export const processExternalPaymentV1 = server.makeExternalContract({
  definition: processExternalPaymentDefinitionV1,
  request: ({ payload }) =>
    PaymentProvider.use(provider =>
      provider.pay({ key: payload.key, total: payload.total }),
    ),
  continuation: finishPaymentV1,
});
```

This response schema represents a confirmed charge. A provider that can
return a decline needs a response schema that distinguishes the two decisions.
`finishPaymentV1` gets the frozen request payload and the decoded response or
`IExternalRequestFailure`. Both cases carry `recordedAt`. It checks the current
payment before applying a local change. A request failure can leave the charge
uncertain. Keep the request key for reconciliation.

## Originating owner and authority

Aggregate and service external emissions supply `{ payload }`. Each external operation definition
captures the exact pure external definition whose same-family backend
implementation is registered in the emitting owner's `external` map. Original preparation
checks `implementation.external.definition` by object identity before allocating
work. The originating Chain enqueues the assignment on the pinned
AggregateVersionRepo or ServiceVersionRepo in contiguous enqueue order. That
version repo executes `request` and retains the first `externalOutcome`. With
a continuation, it freezes the complete `{ payload, outcome }` and submits it
to the Chain with the parent command's `id` and `operationIndex`. The Chain
assigns a new ID and position to the continuation and returns the original
index on exact redelivery.

Register `external: { processExternalPayment: processExternalPaymentV1 }`.
The `continuation` field registers `finishPaymentV1` implicitly. Do not add it
to `contracts`, Actor grants or scheduled grants.

For a command in another owner, use `makeCommandOperation` in a server-only
sending program or in the ordinary parent's server-only extension. In this [reservation fixture](https://github.com/morgs32/zerospin/blob/main/packages/system-worker/tests/chain-command-delivery/dispatchServiceWithContinuationV1.ts),
`confirmReservation` returns a number. The sending Service records zero for
a refusal or execution failure.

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

// dispatchServiceWithContinuationV1.ts
const reserve = sdk.makeCommandOperation({
  destination: { service: reservationService, version: 2 },
  contract: confirmReservation,
  continuation: completeReservation,
});
```

The sending program calls `reserve` for `expiresAt <= 0`. The fixture's
extension uses its own `reserveWithOffset` operation for positive values.
Both use the exact `confirmReservation` object for `contract` and `continues`.
Each operation registers its continuation implicitly. Keep the operation
module on the server when it imports `completeReservation`. A browser-imported
parent can declare `reserve` through a server-only extension.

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

The constructor binds an exact browser-safe owner definition, explicit release
version and completed ordinary contract without actor claims. System construction
and original preparation require the same owner definition on the completed
release and the same contract object in `release.contracts`.
Aggregate destinations require `aggregateId` in addition to payload.
The destination Chain records `origin: 'operation'` and the
source operation position. Source Actor claims stay with the source. The source transaction freezes the
destination, release, contract and encoded payload with its model changes
and `outcome`. The receiving Chain assigns
the destination command ID on first admission. A failure before the sending
command commits leaves no pending operation or continuation.

## Destination outcomes and continuations

The source Chain sends frozen operations in order per destination. An equal
source position recovers the original assignment after the destination verifies
the retained or published command. A lost reply, stale position, conflicting
reply or bare error leaves the operation pending. Retry the same input and
position. A prior assignment takes precedence over changed grants.

For an admitted command, the source asks `AggregateChain.executeCommand` or
`ServiceChain.executeCommand` for the original evaluation. Match the ID,
position, origin, producer, destination, contract and payload. The continuation
receives the original `ICommandOutcome` with `finalizedAt`, including the
recognized failure on `Failure`.

Before admission, only a proven refusal matching the destination, producer,
source position, operation index and complete command can settle delivery.
A missing declaration or a bare error code is insufficient. The Chain logs
the diagnostic. The continuation receives only
`{ _tag: 'AdmissionRefused' }`, without a destination ID, index or time.

The source saves the settlement on `commandOperationOutbox.destinationOutcome`
before advancing that destination. It appends the private command and deletes
the pending row atomically. Recovery after an interrupted append reuses the
settlement. With no continuation, the Chain clears the settled row directly.

The continuation receives its own admitted `commandId`, the frozen `payload`
and the typed `outcome`. It reads current local state and can change only local
models. Replay uses the same child ID and frozen input at the child's position,
even after withdrawal. A receiving release can reach a different local outcome
without changing the original or repeating the provider or destination work.

## Server-only Aggregate and Service extensions

`makeAggregateContractExtension(source, { models, operations, program })` binds
an exact ordinary Aggregate contract to additional server-owned behavior. For a Service, use `makeServiceContractExtension` with an exact ordinary Service contract. Its program runs on every original invocation, including direct system calls, and can record Service model, command and external operations. Import
it from `@zerospin/sdk/server` and register the extension under the source command name
in the owning release’s `extensions` map. Declare its own model read
projections and exact operation definitions. The shared program's model
operations are applied before extension evaluation. The extension may read those
changes and records its own operations; both batches and outgoing intents commit
in one source transaction. A failure rolls the transaction back. On first replay
in another release, that release's extension runs only if the originating
release also declared an extension for the command. It computes target-release
model effects without re-emitting outbound work or allocating new command IDs.
Source and target outcomes can differ. Reconstructing from retained output
applies recorded model operations without reevaluating the extension.
The continuation itself declares its local model operations directly.

Source replay and additional source releases materialize only source models and
allocate no destination IDs or deliveries. Optimistic staging/rebasing validates
the complete batch and likewise creates no outbound work. Model application keeps
original sparse operation indexes and inverse undo order. Destination releases replay their own
admitted history. Changing historical derivation does not regenerate downstream
commands; changed downstream facts require an explicit new source command.
Projections apply model operations only. Provider requests remain external work
with authored retry, idempotency and response evidence.

## Private observations

For a release API read inside an external `request`, declare the exact Service
release and methods on the implementation. For example,
`serviceApis: { users: { release: usersV1, methods: ['findUsername'] } }`
provides `serviceApis.users.findUsername(name)` in the request callback.
Branch on the yielded `IResult`'s `_tag` to read `success` or `failure`. An
RPC rejection still fails the Effect. The declaration records the pinned
dependency in the SystemSpec.

In a trusted backend, select the exact release and call a named method.

```ts
import { makeSystemApi } from '@zerospin/sdk/server';

const api = makeSystemApi({ url, secretKey });
const marketplace = api.getServiceApi(marketplaceServiceReleaseV1);
const readProducts = marketplace.queries.findQuoteProducts({ productIds });
```

The read Effect yields an `IResult` from committed state. It creates no
command or reservation. Recheck facts that must still hold in the owning
command. Keep Instance secrets on the server. Browser data comes from
authenticated Service Actor selections and local Session queries. Provider
observations become model changes through their registered continuation.

## Retry and completion

| Version repo state                           | Recovery                                                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------- |
| Queued or running without a recorded outcome | A new activation executes the frozen request. The current activation skips a live ID. |
| Recorded outcome                             | Build the continuation from the saved success or failure.                             |
| Stored submission                            | Resend the exact private command until the Chain acknowledges admission.              |
| Verified content conflict                    | Retain the conflict and allow independent IDs to proceed.                             |

The authored Effect owns provider retry schedules and deadlines. An interrupted
request can repeat after the provider finished but before the version repo
recorded its outcome. Reads can observe a new value. Writes must carry the same
stable logical identity on every call and the provider must honor it, including
during overlapping attempts. The admitted continuation runs its program
against current domain state.

See the Handbook on [external operations and recovery](https://github.com/morgs32/zerospin/blob/main/docs/content/handbook/external-work.md).
