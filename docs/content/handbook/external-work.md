---
title: External work
description: Schedule server-owned requests and deterministic continuations for providers and cross-owner command requests.
order: 9
---

## Separate a provider request from resource mutation

Provider requests cannot participate in the synchronous resource transaction.
Pure external declarations and their backend implementations preserve that boundary:

1. The shared ordinary program records a same-family pure definition's exact
   `.externalOperation` with payload alone. Browser staging checks it and applies
   only the batch's model operations.
2. Original canonical execution resolves its exact owner-local backend
   implementation and freezes work with source changes and `outcome`.
3. AggregateChain or ServiceChain records the frozen assignment with its next
   `enqueueIndex` for the addressed release and calls its version repo's
   `enqueueInvocation`. The pinned AggregateVersionRepo or ServiceVersionRepo
   commits the assignment, acknowledges the index and runs the authored request.
4. The version repo records the first usable response or request failure. It
   selects `onSuccess` or `onFailure` from that observation and stores the
   resulting ordinary command and any payload failure before delivery. The
   originating Chain identifies the operation by the parent command’s canonical `id` and `operationIndex`. It assigns the continuation its own canonical `id` on first admission.
5. The ordinary command runs its guard and program against current owner
   state. Every replaying release consumes the admitted contract and encoded
   payload through ordinary replay and adaptation rules.

Import `defineAggregateExternalContract` and `defineServiceExternalContract` from
`@zerospin/sdk` for pure name, version, payload and response
declarations. Supply the backend implementation using
`makeExternalContract({ definition, request, onSuccess, onFailure })`. Each branch supplies `{ contract, payload }`.
Its synchronous mapper receives `{ payload, response }` on success or
`{ payload, failure }` on request failure, using the decoded frozen request
payload. Rebuilding from the same frozen payload and recorded outcome must produce the same continuation payload. A usable declined payment response selects `onSuccess`.

Keep provider calls in `request`. To read another Service, declare the exact
Service release and methods on the external implementation. For example,
`serviceApis: { users: { release: usersV1, methods: ['findUsername'] } }` supplies
`serviceApis.users.findUsername(name)` inside `request`. The ordinary continuation's guard or
program checks the current owner state before applying model changes.

### Foreground execution and alarm recovery

`executeDirectCommand` waits for exact admission of each external continuation
and recursively drives evaluation of its external descendants. It returns the
parent command’s outcome when those evaluations finish. Disconnecting ends the
caller’s wait. The Chain continues to deliver outstanding assignments, and
the version repo continues outstanding invocations.

The Chain dispatches consecutive assignments for each pinned release. Its
dispatch row can be deleted when the VersionRepo commits the assignment and
its enqueue cursor together. That acknowledgement proves durable transfer.
It says nothing about whether the provider has run. A gap stops that release's
dispatch. A repeated covered index returns the committed cursor.

The pinned AggregateVersionRepo or ServiceVersionRepo starts the invocation at each new `enqueueIndex`. Its alarm skips a
request already running in that activation. After a restart it repeats an
unfinished request with the frozen payload, rebuilds a continuation from a
recorded response, or resends the exact stored command. `AggregateVersionRepo`
supplies the same owning `aggregateId` from its pinned address on every provider
call. Service requests and continuation mappers do not receive that field. An exact resend returns
the original Chain index. A content conflict stops that delivery, surfaces to
the waiting caller, and leaves other invocations free to finish.

## The opponent in Tic Tac Toe

The ordinary `playX` program records the board update and, while the game is in
play, `operations.playO(...)` using the pure
`playExternalOMoveDefinitionV1.externalOperation`. Browser staging applies only the
X update. Original canonical preparation freezes the payload-only O work under
the originating aggregate instance and release. `playExternalOMove` consumes that
definition, requests a square through backend `ChooseComputerMove`, and checks the
response through the definition's `Schema.Int` codec.

The [`applyComputerMove` continuation](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/applyComputerMoveV1.ts) checks the retained board and the current authoritative game before applying O. If the move no longer fits, it fails as `invalid-move`. The external response is data for that check, not permission to bypass it.

Read the complete [ordinary X move](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playXV1.ts) and [external O move](https://github.com/morgs32/zerospin/blob/main/examples/tic-tac-toe/src/contracts/playExternalOMoveV1.ts). The browser stage result for X does not mean O has finished, and O's work can continue with the tab closed.

## Call another owner through its command boundary

Use browser-safe `makeCommandOperation` for an ordinary command in another
registered release of the same System:

```ts
const updateMembership = sdk.makeCommandOperation({
  destination: { service: membershipService, version: 1 },
  contract: setMembershipV1,
});
// Declare operations: { updateMembership } in the ordinary program or continuation.
yield * operations.updateMembership({ payload: membership });
```

Aggregate destinations use `{ aggregate: ownerDefinition, version: 1 }` and require
`aggregateId` when recording. The exact owner definition and claims-free ordinary
contract must be granted in that release's `actors.system.contracts`. System construction and
original preparation check both object identities. Original source execution
freezes the destination address, release, contract and encoded payload with its
source changes and `outcome`. The receiving Chain assigns the command ID on
first admission. If the reply is lost, the source sends the same frozen input
and source operation position. The receiving Chain returns the original ID and
destination index. A terminal admission refusal is logged and
consumes the pending operation without invoking either continuation. After
admission, the originating Chain retains the first finalized destination
`outcome` on the pending row until settlement.
Destination execution or refusal remains independent of source success. Source
replay, extra parallel releases, projections and optimistic rebasing create no
fresh outgoing commands or destination IDs.

To continue in the originating owner, add `onSuccess` or `onFailure` to
`makeCommandOperation` and register every selected ordinary contract under
`contracts` on the source release. Each branch is `{ contract, payload }`.
The Effect receives `{ payload, success }` or `{ payload, failure }`.
Here `payload` is the frozen outgoing command payload. `success` is the
decoded destination result, and `failure` is the destination command's
finalized execution failure. The pinned sending release builds the payload
and its Chain admits the ordinary command. A finalized destination outcome
selects the branch independently of work the destination emits. If continuation
admission is interrupted, the sending Chain retries with the retained destination
`outcome`. It assigns the child ID when it appends the command and deletes the
pending operation in the same transaction.

Shopping uses both branches when its User Aggregate sends `commitPromotion`
to the Promotion Service before payment. See the [checkout example](/guides/server-and-external-work#send-an-ordinary-command-to-another-release).

Use `makeAggregateContractExtension` or `makeServiceContractExtension` to add a
server-only program to an ordinary contract. The extension declares its own
projections and operations. Agent-only contracts declare their operations
directly and cannot be extended. Register the extension under
`extensions` on the source release. Shared model operations apply before the
extension reads, and both batches and recorded outgoing work commit together.
A failure rolls them back. On first replay in another release, its extension
runs only if the originating release also declared an extension for the command.
It applies the replaying release's model effects without producing additional
outbound work. Reconstruction from retained output does not reevaluate it.

For an API outside that System, an authored external request may acquire an explicit
backend capability. Keep credentials out of browser code and retained payloads, and
reuse remote business idempotency keys across uncertain retries. Its recorded
continuation returns to the originating owner; provider evidence grants no authority
to bypass another owner's command rules.

### Why a reservation outlives a checkout attempt

In Shopping, the User Aggregate owns the shopper's intent to apply a
promotion. The Promotion Service owns capacity, expiry and redemption.
A read-only shopper session displays that Service decision. Seeing the
reservation change never starts payment.

An uncommitted hold can expire. After the Service commits it to a particular
Purchase, a lost payment reply must leave the allocation in place until
reconciliation. Otherwise a second shopper could consume the same capacity.
A decline releases it. A redemption continues to count toward the lifetime
limit. A cancellation that arrives before a reserve records a released row
so a delayed request cannot reopen that ID. Follow the
[checkout example](/guides/server-and-external-work#send-an-ordinary-command-to-another-release)
to see where the continuation checks the Purchase identity.

## Access an app-owned R2 bucket from a Team release

The Team Chatroom app owns the personal upload POST and private attachment GET. The Team release’s external `request` copies a sender’s original into a Team attachment in the same bucket. The operation payload carries only the verified sender’s User Aggregate ID, original asset ID, and stable attachment ID recorded by `sendMessage`. The request uses that User ID and asset ID for the source, and the executing Team’s `aggregateId` and attachment ID for the copy destination. The deployment supplies storage access.

Team Chatroom declares its ownership read on the Team release.

```ts
aggregateApiGrants: [{
  aggregateName: 'user',
  aggregateVersion: 1,
  methods: ['ownsOriginal'],
}]
```

When a copy is needed, the Team release calls `INSTANCE_ROUTER.readAggregateApi` with the sender’s User Aggregate ID, the `ownsOriginal` method, and the original asset ID. InstanceRouter checks the Team release’s accepted grant before reading the User Aggregate.

### Local development

Team Chatroom configures the native R2 binding in Wrangler. The generated owner-release Worker inherits it. The app and seed must use the same local bucket and persistence directory (`.wrangler/public-files`) so a file the app uploads is visible to the Team release. [Local Media Library guide](/guides/media-library#run-team-chatroom-locally)

```ts
const wrangler = {
  r2_buckets: [
    { binding: 'PUBLIC_FILES', bucket_name: 'team-chatroom-public-files' },
  ],
};
```

The native destination lookup is `await env.PUBLIC_FILES.head(teamAttachmentKey)`. A native binding is also an option for a deployed Worker when it shares the bucket’s Cloudflare account. [Cloudflare R2 binding configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#r2-buckets)

### Customer bucket in Zerospin Cloud

When the Team release runs in Zerospin’s Cloudflare account and the bucket lives in the customer’s account, the release can call the customer’s R2 S3 endpoint directly. The customer creates an R2 access key pair with **Object Read & Write** permission limited to their media bucket. The Team release needs the endpoint and bucket for the addressed Instance, plus the key pair as Worker secrets. [R2 credential setup](https://developers.cloudflare.com/r2/get-started/s3/)

| Example binding        | Customer supplies                  | Team release receives |
| ---------------------- | ---------------------------------- | --------------------- |
| `R2_ENDPOINT`          | R2 S3 endpoint shown by Cloudflare | Configuration         |
| `R2_BUCKET`            | Customer’s media bucket name       | Configuration         |
| `R2_ACCESS_KEY_ID`     | R2 access key ID                   | Worker secret         |
| `R2_SECRET_ACCESS_KEY` | R2 secret access key               | Worker secret         |

The example assumes the Team release Worker already has these bindings. Keep secret values out of the bundle, browser and operation payload. The `ownsOriginal` grant authorizes a read from the User Aggregate. It supplies no storage credentials. `ZEROSPIN_SECRET_KEY` authenticates calls to Zerospin. R2 authenticates the outbound storage calls with its own key pair. [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

```ts
import { AwsClient } from 'aws4fetch';

const r2 = new AwsClient({
  accessKeyId: env.R2_ACCESS_KEY_ID,
  secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  region: 'auto',
  service: 's3',
  retries: 0,
});
const path = [env.R2_BUCKET, ...teamAttachmentKey.split('/')]
  .map(encodeURIComponent).join('/');
const destination = await r2.fetch(new URL('/' + path, env.R2_ENDPOINT), {
  method: 'HEAD',
  redirect: 'error',
});
```

`@zerospin/media-library` uses this signed request when the release receives S3 settings. Its native binding and S3 implementations both handle a missing object and conditional creation. The Team release follows the same copy procedure with either transport.

1. Inspect the destination first. A copy with matching source identity succeeds, even if the sender has since deleted the original. A conflicting source fails that attachment and leaves the existing object intact.
2. If the destination is absent, query the sender’s User Aggregate to verify ownership before reading the original. Conditionally create the Team object with its source identity alongside its bytes. If another attempt created it first, inspect that object.
3. If a write may have succeeded and its reply was lost, `copyAttachmentV1.request` retries the same copy with `Effect.retry(Schedule.spaced('5 seconds'))`. A definitive `ready` or `failed` response finishes the request. The Team’s `AggregateVersionRepo` maps that response to `finishAttachment`. `AggregateChain` admits the command and delivers it to `AggregateVersionRepo` to mark the attachment ready or failed. The private GET checks current Team membership and ready status before serving bytes.

## Freeze checkout lines before requesting a quote

Shopping keeps the cart and purchase together in the user aggregate. Checked `checkoutV1` creates a preparing purchase and frozen purchase-item rows and links the cart. The same ordinary program records the pure aggregate-owned quotation operation from that snapshot.

Its request reads a typed Marketplace product selection and derives a quote outside the model transaction. The response carries authoritative names, prices and a total, or a typed refusal. The continuation validates the quote against the frozen lines and records prices. If the purchase has a promotion reservation, it records a `commitPromotion` command and waits for the commitment continuation before starting payment. Otherwise it schedules `processExternalPayment` immediately. A quotation failure can safely refuse checkout because no payment was requested.

Payment uncertainty is different: a provider may have charged before its response was lost. Record `needs_reconciliation` and retain the cart lock. A paid result clears the matching cart items and updates the same purchase atomically; decline leaves the cart editable. The UI observes that retained purchase through its cart query.

Read the [ordinary Shopping checkout](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/checkoutV1.ts) and [quotation continuation](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/applyPurchaseQuoteV1.ts). Neither the local staging result nor the quotation command's completion represents a completed payment.

## Register declarations explicitly

The owner release’s `contracts` inventory includes explicitly listed versions
and contracts declared in its Actor and external grants. Register each
ordinary operation follow-up explicitly in `contracts`. Its recorded operation
and branch grant invocation. A successor can keep a contract in its inventory
for replay after removing the branch that produced it. Agent-only contracts cannot act as continuations.
Their fresh invocation requires a [command schedule](/reference/sdk#agent-command-schedules).
Each backend external implementation is registered in `release.external`. The
implementation retains its pure object as `contract.external.definition`. Every emitted definition must resolve to that
same-family implementation.
The pinned version repo submits the selected continuation with
the parent command’s canonical `id`, `operationIndex` and parent Chain position. The Chain validates
the submitted release, parent position and branch against its frozen assignment.
The admitted continuation uses its own guard and program with canonical owner
reads and no Actor claims.

The ordinary program receives decoded payload, declared failures, scoped
reads, named recording methods and aggregate instance identity where applicable.
Actor commands retain selected rows and columns. Guards cannot record operations;
reads observe pre-application state throughout collection. Both evaluation contexts
check the complete batch/result, while only original canonical execution prepares
outgoing work. Escaping failure discards the complete evaluation, and whole-evaluation
retries use a fresh collector. Result encoding finishes before operation application.

The pinned version repo maps its recorded external outcome to the declared
ordinary continuation and retains the complete submission through Chain
acknowledgement. Replay consumes the admitted command's encoded payload.

## Design retries at the provider boundary

**Every external `request` must be safe to repeat with its frozen payload.**
A provider can finish and its reply can be lost before AggregateVersionRepo or
ServiceVersionRepo records the response. Recovery can then call `request` again.

A repeated read, such as a username lookup, can return the current value. A
write needs a stable identity for that logical write in its frozen payload and
a provider that honors it on every attempt. Use the same payment idempotency
key, or conditionally create a Team attachment at the same destination and
recognize an existing copy from the same source. Overlapping attempts must
produce at most one charge or attachment.

The authored Effect owns its provider retries, schedule and deadline. A
recorded `externalOutcome` is either `{ _tag: 'Success', success, recordedAt }`
or `{ _tag: 'Failure', failure, recordedAt }`. A usable JSON-null response has
`success: null`. A failure means the request ended without a usable response.
If saving the outcome fails, the version repo keeps recovery armed and retries
from its last durable step. Once the outcome is stored, recovery can complete
delivery without repeating the provider request.

An originating command's retained `outcome` is independent of the continuation's
later `outcome`. Represent payment state, delivery status, or a tracking label in domain resources and make the UI observe that state. Shopping permits tracking only for paid purchases. Avoid a generic “done” toast that combines all those stages.

The [server and external-work guide](/guides/server-and-external-work) covers the executable path, including server commands and the exact finalization boundary.
