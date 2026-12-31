---
title: External work
description: Schedule server-owned requests and deterministic continuations for providers and cross-owner command requests.
order: 9
---

## Register a private continuation

An operation can name one `continuation` for all its results. Use
`makeContinuation` from `@zerospin/sdk/server` with a versioned definition in
the emitting family. Set `continues` to the exact destination command or pure
external definition. The program receives its own admitted `commandId`, the
operation's frozen `payload` and its typed `outcome`. The operation supplies
both codecs.

The emitting release includes that implementation in its execution inventory
even when an extension declares the operation. Only that recorded operation
can issue it. Leave it out of explicit `contracts`, Actor grants and Agent
schedules. A continuation can read current local state and record local model
operations. It cannot declare an extension, send a command or request external
work. A committed change can update selections or make separately scheduled work due.

The continuation has its own `id`, Chain position and `outcome`. The parent
command settles independently. A guard or extension failure that rolls back
the sending command leaves no operation and therefore no continuation.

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
4. The version repo stores the first usable response or request failure.
   If the implementation names a continuation, the VersionRepo freezes the
   complete request payload and observation and submits them to the originating
   Chain. The Chain checks the parent ID, operation index, release and input.
5. The continuation reads the current owner models at its own position.
   [Replay](/handbook/version-history#replay-a-finalized-command) reads the
   admitted input directly.

Import `defineAggregateExternalContract` and `defineServiceExternalContract` from
`@zerospin/sdk` for pure name, version, payload and response declarations.
Use `makeExternalContract({ definition, request, continuation })` from
`@zerospin/sdk/server` for the implementation. A usable decline is a
`Success` carrying the provider's decision. A request that ends without a
usable response yields `Failure` with `IExternalRequestFailure`. Both include
`recordedAt`. Only recorded destination commands can yield `AdmissionRefused`.

Keep provider calls in `request`. To read another Service, declare the exact
Service release and methods on the external implementation. For example,
`serviceApis: { users: { release: usersV1, methods: ['findUsername'] } }` supplies
`serviceApis.users.findUsername(name)` inside `request`.

### Foreground execution and alarm recovery

`executeDirectCommand` waits for admission and evaluation of the external
continuations named by the original command's operations. It returns the
original command's `outcome`. Ordinary destination commands proceed
independently. Disconnecting ends the caller's wait. The Chain and the
VersionRepo continue their outstanding work.

The Chain dispatches consecutive assignments for each pinned release. Its
dispatch row can be deleted when the VersionRepo commits the assignment and
its enqueue cursor together. That acknowledgement proves durable transfer.
It says nothing about whether the provider has run. A gap stops that release's
dispatch. A repeated covered index returns the committed cursor.

The pinned AggregateVersionRepo or ServiceVersionRepo starts the invocation
at each new `enqueueIndex`. Its alarm skips a request already running in that
activation. After restart, the VersionRepo repeats an unfinished request with
the frozen payload, builds the continuation from a saved observation, or
resends the exact stored submission. AggregateVersionRepo supplies the same
owning `aggregateId` on each provider call. A Service request has no Aggregate
address.

An exact resend returns the original Chain index. A content conflict pauses
that delivery, surfaces to the waiting caller and leaves other invocations
free to finish.

## The opponent in Tic Tac Toe

`playX` commits the X move and, if the game is still in play, records a
request for O. The provider can respond after the tab closes.
`applyComputerMove` checks the frozen board against the current game before
applying a valid move or recording a request failure. A stale board produces
`invalid-move`. Read the game to see whether O played.

See the [move program and continuation](/guides/server-and-external-work#schedule-work-in-the-ordinary-move-program).

## Call another owner through its command boundary

Use `makeCommandOperation` for an ordinary command on another release of the
same System. The destination must grant the exact ordinary command.
The [reservation example](/guides/server-and-external-work#send-an-ordinary-command-to-another-release)
shows how to record the operation and handle its result on the sending Service.

The emitting Chain freezes the destination address, release, contract and
encoded payload with the parent's `outcome`. For an admitted command it
uses the destination Chain's **original** `ICommandOutcome`, including
`finalizedAt`. A proven refusal before admission supplies only
`{ _tag: 'AdmissionRefused' }`. An uncertain reply leaves the operation
pending. [Recorded delivery](/handbook/command-lifecycle#follow-a-result-or-a-recorded-command)
explains how the Chain verifies the result and recovers an interrupted append.
See [why retries stop after a definitive failure](/handbook/questionable-decisions#retrying-a-definitively-failed-outgoing-command).

Use `makeAggregateContractExtension` or `makeServiceContractExtension` to add a
server-only program to an ordinary contract. The extension declares its own
projections and operations, including a command operation that names a private
continuation. Agent-only contracts declare their operations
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
3. If a write may have succeeded and its reply was lost, `copyAttachmentV1.request` retries the same copy with `Effect.retry(Schedule.spaced('5 seconds'))`. A definitive `ready` or `failed` response finishes the request. The Team’s `AggregateVersionRepo` freezes the request payload and response for `finishAttachment`. `AggregateChain` admits the command and delivers it to `AggregateVersionRepo` to mark the attachment ready or failed. The private GET checks current Team membership and ready status before serving bytes.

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

The originating command and the continuation each have their own `outcome`.
To tell whether O played, read the game. To tell whether an attachment is
ready, read its status. A successful parent command establishes that it
recorded the work.

See [server commands and external work](/guides/server-and-external-work) for the typed declarations.
