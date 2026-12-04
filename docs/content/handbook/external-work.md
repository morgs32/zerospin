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
3. AggregateChain or ServiceChain invokes the emitting release's backend
   `request` after commit and retains the first provider observation on the
   pending operation.
4. The pinned emitting release selects `onSuccess` for a usable response and
   `onFailure` for a recorded request failure. The selected mapper returns the
   payload of a claims-free ordinary contract registered in the emitting release’s `contracts` inventory.
   The Chain appends that command and deletes pending work in one transaction.
5. The ordinary command runs its guard and program against current owner
   state. Every replaying release consumes the admitted contract and encoded
   payload through ordinary replay and adaptation rules.

Import `defineAggregateExternalContract` and `defineServiceExternalContract` from
`@zerospin/sdk/browser` for pure name, version, payload, response and timeout
declarations. Supply the backend implementation using
`makeAggregateExternalContractRelease(definition, { request, onSuccess, onFailure })`
or its Service equivalent. Each branch supplies `{ contract, payload }`.
Its synchronous mapper receives `{ payload, response }` on success or
`{ payload, failure }` on request failure, using the decoded frozen request
payload. Rebuilding from the same frozen payload and recorded outcome must produce the same continuation payload. A usable declined payment response selects `onSuccess`.

Keep provider services in `request`. Model reads belong in the ordinary
continuation's guard or program. If the builder or admission fails, the Chain
keeps the observation for retry. Admission commits one child at its stable ID.
Execution refusal belongs to that child's own `outcome`.

### Foreground execution and alarm recovery

For an administrative seed invocation, AggregateChain or ServiceChain reserves each external attempt while writing its outbox row. The Chain starts those requests immediately and drives evaluation of each admitted continuation, including descendant work. The original command keeps its own outcome. A seed that needs a particular resource state can read it once after the call returns.

Ordinary background dispatch runs from the Chain alarm in bounded batches. A durable attempt deadline covers dispatch and the owner release’s remaining request time. On recovery, a retained observation can admit its continuation immediately. An expired unresolved attempt can run again while an earlier provider write is still completing. For Team copies, an ambiguous transport or write result leaves the attachment pending. Retrying the same Team destination resolves whether the original write succeeded.

## The opponent in Tic Tac Toe

The ordinary `playX` program records the board update and, while the game is in
play, `operations.playO(...)` using the pure
`playExternalOMoveDefinitionV1.externalOperation`. Browser staging applies only the
X update. Original canonical preparation freezes the payload-only O work under
the originating aggregate instance and release. `playExternalOMove` consumes that
definition, requests a square through backend `ChooseComputerMove`, and checks the
response through the definition's `Schema.Int` codec.

The continuation checks the retained board and the current authoritative game before applying O. If the move no longer fits, it fails as `invalid-move`. The external response is data for that check, not permission to bypass it.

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
contract must be granted in that release's `system` map. System construction and
original preparation check both object identities. Original source execution
allocates and freezes the complete `kind: 'system'` command with its source changes
and `outcome`.
The source Chain independently delivers each frozen command. Uncertain delivery
retries the same command ID, including when the destination Chain admitted
the command and its reply was lost. A terminal admission refusal is logged and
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
outcome and the same child ID.

Shopping uses both branches when its User Aggregate sends `commitPromotion`
to the Promotion Service before payment. See the [checkout example](/guides/server-and-external-work#send-an-ordinary-command-to-another-release).

Use `makeAggregateContractExtension` or `makeServiceContractExtension` to add a
server-only program with its own projections and operations. Register it under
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

## Access an app-owned R2 bucket from a Team release

The Team Chatroom app owns the personal upload POST and private attachment GET. The Team release’s external `request` copies a sender’s original into a Team attachment in the same bucket. The operation payload carries the verified sender ID, original asset ID and stable Team attachment identity recorded by `sendMessage`. The deployment supplies storage access.

Team Chatroom’s deployment config grants one ownership read to the Team release.

```ts
aggregateApiGrants: [{
  from: { aggregateName: 'team', aggregateVersion: 1 },
  to: { aggregateName: 'user', aggregateVersion: 1, methods: ['ownsOriginal'] },
}]
```

The Team release supplies the sender’s User Aggregate ID to its private `INSTANCE_ROUTER` binding and calls `ownsOriginal` on the returned capability. The binding carries the grant and the capability exposes only its granted methods.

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

When the Team release runs in Zerospin’s Cloudflare account and the bucket lives in the customer’s account, the release can call the customer’s R2 S3 endpoint directly. The customer creates an R2 access key pair with **Object Read & Write** permission limited to their media bucket. The proposed Cloud flow stores it on the selected Zerospin Instance and grants it to the Team release. Each Instance can point the same release at its own bucket. [R2 credential setup](https://developers.cloudflare.com/r2/get-started/s3/)

| Example binding        | Customer supplies                  | Team release receives |
| ---------------------- | ---------------------------------- | --------------------- |
| `R2_ENDPOINT`          | R2 S3 endpoint shown by Cloudflare | Configuration         |
| `R2_BUCKET`            | Customer’s media bucket name       | Configuration         |
| `R2_ACCESS_KEY_ID`     | R2 access key ID                   | Worker secret         |
| `R2_SECRET_ACCESS_KEY` | R2 secret access key               | Worker secret         |

Customer-managed Instance secrets and per-release grants are planned Cloud features. The release bundle declares the binding names. At deployment, Cloud resolves the values for that Instance and installs the secret bindings on the authorized release Worker. `ZEROSPIN_SECRET_KEY` authenticates calls to Zerospin. R2 authenticates the outbound storage calls with its own key pair. [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)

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
3. If a write may have succeeded and its reply was lost, retry with the same identities. After a definitive observation, `AggregateChain` admits the continuation and the Team’s `AggregateVersionRepo` executes it to mark the attachment ready or failed. The private GET checks current Team membership and ready status before serving bytes.

## Freeze checkout lines before requesting a quote

Shopping keeps the cart and purchase together in the user aggregate. Checked `checkoutV1` creates a preparing purchase and frozen purchase-item rows and links the cart. The same ordinary program records the pure aggregate-owned quotation operation from that snapshot.

Its request reads a typed Marketplace product selection and derives a quote outside the model transaction. The response carries authoritative names, prices and a total, or a typed refusal. The continuation validates the quote against the frozen lines and records prices. If the purchase has a promotion reservation, it records a `commitPromotion` command and waits for the commitment continuation before starting payment. Otherwise it schedules `processExternalPayment` immediately. A quotation failure can safely refuse checkout because no payment was requested.

Payment uncertainty is different: a provider may have charged before its response was lost. Record `needs_reconciliation` and retain the cart lock. A paid result clears the matching cart items and updates the same purchase atomically; decline leaves the cart editable. The UI observes that retained purchase through its cart query.

Read the [ordinary Shopping checkout](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/checkoutV1.ts) and [quotation continuation](https://github.com/morgs32/zerospin/blob/main/examples/shopping/src/zerospin/aggregates/user/contracts/getExternalPurchaseQuoteV1.ts). Neither the local staging result nor the quotation command's completion represents a completed payment.

## Register declarations explicitly

The owner release’s `contracts` inventory includes explicitly listed versions
and contracts declared in its Actor, System and external grants. Register each
ordinary operation follow-up explicitly in `contracts`. Its recorded operation
and branch grant invocation. A successor can keep a contract in its inventory
for replay after removing the branch that produced it. Agent grants separately
bind exact versions from their owner release.
Each backend external implementation is registered in `release.external`. The
implementation retains its pure object as `contract.external.definition`. Every emitted definition must resolve to that
same-family implementation. Actor claims checks inspect the resolved implementation.
Recorded continuations retain the originating owner/release and immediate
`originCommandId`, with `claims: null` in their guard/program. Backend external
implementations cannot declare a claims codec. The retained work occurrence
provides continuation authority; the continuation has no Actor claims or Node
submission position. It uses canonical owner reads and its own guard/program,
without an Actor-specific guard or browser command allowlist entry.

The ordinary program receives decoded payload, claims, declared failures, scoped
reads, named recording methods and aggregate instance identity where applicable.
Actor commands retain selected rows and columns. Guards cannot record operations;
reads observe pre-application state throughout collection. Both evaluation contexts
check the complete batch/result, while only original canonical execution prepares
outgoing work. Escaping failure discards the complete evaluation, and whole-evaluation
retries use a fresh collector. Result encoding finishes before operation application.

Fresh settlement invokes the emitting release to select and encode the
ordinary continuation. Recovery reuses the first retained observation until
the child command and pending-row deletion commit. The admitted command
contains the authored continuation payload for replay.

## Design retries at the provider boundary

Durable scheduling does not make an external API exactly-once. A connection can fail after a provider processed a request. Use provider idempotency and stable domain identities where the provider supports them; inspect the example's provider adapter before choosing the key. Do not invent a new purchase or payment identity each time a continuation is retried.

The pure definition’s `timeoutMs` defaults to 30 seconds. The Chain sets one absolute deadline for each attempt, including dispatch, provider work and authored retries. The owner release receives the remaining time. An external implementation can set `retryUncertainRequests: true` when repeating the same provider operation can safely reconcile a missing response. Return definitive provider decisions in the declared response. A request error or timeout leaves that operation available for recovery. The first
`externalOutcome` records either `{ _tag: 'Success', success, recordedAt }` or
`{ _tag: 'Failure', failure, recordedAt }`. A successful JSON-null response has
`success: null`; absence of an observation is a separate state. A request failure
means no usable response was obtained and can still leave the provider's result
uncertain. Storage failure belongs to infrastructure recovery, not to a fabricated
provider observation. An admitted continuation retry uses the retained observation
without repeating the request. The continuation can handle either observation
branch and still commit a successful command `outcome.result`.

An originating command's retained `outcome` is independent of the continuation's
later `outcome`. Represent payment state, delivery status, or a tracking label in domain resources and make the UI observe that state. Shopping permits tracking only for paid purchases. Avoid a generic “done” toast that combines all those stages.

The [server and external-work guide](/guides/server-and-external-work) covers the executable path, including server commands and the exact finalization boundary.
