# App-owned endpoints, Aggregate and Service APIs, and Team Chatroom attachments

**Date** 2026-12-01  
**Focus** Continue Morgan’s design interview toward a spec. The parent chat owns implementation and verification.

## Goal

Specify how an app server calls an exact Aggregate or Service release’s authored read methods from outside the Zerospin runtime. Use Team Chatroom’s private attachment GET, personal upload POST, and browser Actor session as the end-to-end case. [MOR-542](https://linear.app/morganatwork/issue/MOR-542/replace-actor-http-with-system-api-routing-add-server-side-aggregate) is the canonical implementation spec.

## Done

1. Morgan chose app-owned HTTP endpoints in local development, self-hosted deployments, and Cloud. Retire `system.api` everywhere. The app server can use the existing Instance secret. Morgan wants RPC targets exposing declared methods such as `teamApi.findMemberAttachment({ userId, assetId })`. The separate Cloud API Worker proposal is superseded.
2. The [Media Library glossary entry](../glossary.md#media-library-design) records the agreed storage, upload, personal library, offline send, Team copy, and deletion behavior. A sender may attach only their own original uploads. A Team member’s ability to download a copy gives them no right to use that copy’s ID in another message.
3. Team Chatroom’s [app routes](../../examples/team-chatroom/src/server/routes.ts) dispatch the private GET and personal POST. The [server client](../../packages/sdk/src/server/createServerClient.ts) addresses the configured Instance. The [signed-in Actor and HTTP integration fixture](../../packages/system-worker/tests/team-chatroom-http/team-chatroom-http.workerd.spec.ts) exercises the app handlers against the release Workers.

## Approved design

- AggregateChain and ServiceChain retain pending external operations in SQLite and ensure a durable wake when appending work. Ordinary background dispatch runs in the Chain’s `alarm()`. It starts independent calls for a bounded batch, retains each definitive observation as its call settles, and awaits the batch before returning. Preserve recovery scheduling through settlement failures and appends during a batch. A slow request can delay later shared alarm work. Cloudflare serializes alarm handlers per Durable Object instance and limits automatic retries. Remove detached dispatch and `inFlightCommandIds`. Batch size and scheduling details remain implementation choices. [Chain dispatch and recovery](../architecture/server/DeliveryAndRecovery.md)
- For a seed command, one call to `executeAggregateCommand` or `executeServiceCommand` admits the original command and drives evaluation. When the Chain records the resulting external work, it commits each outbox row and its foreground attempt reservation together and ensures a durable recovery wake. The foreground path immediately starts the requests, including both welcome attachment copies.
- Each external attempt has one Chain-owned absolute deadline derived from the authored `timeoutMs`. Dispatch consumes that budget. The Chain bounds its wait by the deadline and passes the remaining budget to the owner release. An exhausted attempt cannot start another provider call.
- As each definitive observation arrives, the Chain retains it. It then atomically admits the continuation with the stable `externalCommandId` and deletes the pending row. The foreground path directly drives evaluation of that already-admitted child. Calling the public execute method again would admit a fresh command. Apply the same procedure recursively to external work emitted by descendants. On the successful foreground path the seed call returns after descendant evaluation, without polling attachment rows or waiting for alarm dispatch.
- Before a foreground reservation expires, the alarm skips that unresolved attempt, handles other eligible work and preserves a wake for expiry. On the first wake at or after expiry it re-reads the operation. A missing row means continuation admission committed. A retained observation allows admission to resume. A pending row without a definitive observation permits recovery with a fresh attempt deadline and the same operation and destination identities. A timed-out or disconnected seed caller can stop waiting while durable recovery continues. Expiry permits takeover even if the prior R2 write is still running.
- The Team release’s external `request` performs the copy directly. It receives the stable Team attachment identity, original asset ID and sender identity established at send time. Credentials stay outside retained payloads. Check the destination first. A completed copy with matching source identity succeeds even after original deletion. Reject a conflicting source without overwriting it. For an absent destination, query the sender’s User Aggregate to verify original ownership before reading the bytes, then conditionally create the Team object with its source identity alongside its bytes. If another attempt wins, inspect the winning object using the same match check. Leaving the Team after the message commits does not revoke the copy.
- For this copy operation, preserve lost replies, transport errors and ambiguous timeouts as pending through the authored timeout and owner-release call layers. Retry with the same identities across restarts. An issued write can outlive the caller’s wait and overlap reconciliation. After a definitive observation the Chain retains it and admits the continuation. The Team’s AggregateVersionRepo executes the continuation to set ready or failed. A foreign or definitively missing original fails only that attachment. Other providers retain their authored failure semantics.
- The app owns the personal upload POST and the private attachment GET. Bucket layout and conditional writes can live in `@zerospin/media-library`. The attachment GET requires current Team membership and a ready Team attachment row. A late write after terminal failure can leave unreferenced bytes. The GET must still deny access. This design requires no storage-side failure tombstone.
- The administrative seed stores the welcome files as the sample author's originals, executes `registerAsset` for each, then executes `sendMessage` with the explicit author. Browser sends derive the sender from the Actor session. See the [Media Library glossary](../glossary.md#media-library-design).
- After foreground execution returns successfully, the seed issues one authored Team query for both welcome attachments. Seed setup succeeds only when both rows are ready. If a continuation recorded failure, the seed reports setup failure and identifies the affected file. The original `sendMessage` outcome is preserved.

## Team release access to the app-owned bucket

Locally, the Team release uses `PUBLIC_FILES` bound to `team-chatroom-public-files`. The app, Team release and seed share that bucket and the example’s `.wrangler/public-files` persistence. Same-account deployments can also grant the release a native R2 binding.

For a release hosted in Zerospin’s Cloudflare account and a bucket in the customer’s account, the release signs requests directly to the customer’s R2 S3 endpoint. The customer supplies an R2 Object Read & Write key pair scoped to the bucket, stores it on the selected Zerospin Instance and grants the Team release access. `R2_ENDPOINT` and `R2_BUCKET` are ordinary configuration. `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` are Worker secret bindings. The bundle declares binding names. Cloud resolves values for the Instance and installs them on the authorized release. `ZEROSPIN_SECRET_KEY` authenticates calls to Zerospin.

Customer-managed Instance secrets, release grants, hosted installation of those bindings and cross-account verification remain future work. The handbook describes the intended storage calls and copy rules. [External work handbook](../../docs/content/handbook/external-work.md#access-an-app-owned-r2-bucket-from-a-team-release) · [Deferred Cloud work](../../TODOS.md#zerospin-cloud--instance-secrets-for-customer-owned-r2-buckets)

## Verification for the implementation chat

Verify appends during an awaited batch and continuation admission after recovery from a retained observation. Exercise a successful copy followed by a lost reply and deletion of the original, conflicting source identity, conditional creation under duplicate attempts, independent failure for a foreign or deleted original, an ambiguous transport error remaining pending, and a failed attachment denied even when late bytes exist.

Exercise one foreground seed call through child evaluation and external work emitted by a descendant. Verify that dispatch consumes the authored budget, an exhausted attempt starts no provider call, and an alarm before expiry handles other work while preserving the reserved attempt. After expiry or caller disconnect, exercise recovery with an unresolved prior write and the same destination identity. Verify that recovery reuses retained observations and that a committed continuation is admitted only once.

## App server release APIs

Aggregate and Service releases declare read methods under `api`. The app explicitly passes the Instance URL and secret key when creating its reusable server client. For the private GET it verifies the Clerk session, then calls the exact Team release:

```ts
const teamApi = await instance.getAggregateApi(teamV1, teamId);
const outcome = await teamApi.findMemberAttachment({ userId, assetId });
```

For a Service, `await instance.getServiceApi(serviceV1)` returns that exact release’s methods directly. Each call opens an authenticated Cap’n Web HTTP batch. The gateway obtains a native capability from the addressed `AggregateVersionRepo` or `ServiceVersionRepo`. Each Repo decodes the declared input and invokes the method in a synchronous transaction with an `IContractReadDb` built by `makeContractReadDb`. The object provides scoped reads backed by `findFirst` and `findMany`. The Repo keeps its writable Drizzle handle private. This gives each invocation a consistent view and preserves command execution as the model write boundary.

Verify exact release selection, input decoding, scoped reads and the absence of write methods on the actual database object in both Repo families. Verify the HTTP batch and native capability handoff independently.

## Pointers

1. [Authored Aggregate query](../glossary.md#authored-aggregate-query) · [RPC capability research, including the superseded Cloud placement](../research/cloud-aggregate-query-rpc-targets.md) · [HTTP batch SDK](../../packages/core/src/utils/getApi/getApi.ts).
2. [External work and ordinary continuation contracts](../../docs/content/handbook/external-work.md) · [Team command and membership check](../../examples/team-chatroom/src/zerospin/contracts/sendMessageV1.ts) · [Team query](../../examples/team-chatroom/src/zerospin/teamV1.ts).
3. [User Actor identity and private selections](../../examples/shopping/src/zerospin/aggregates/user/actors/userActorV1.ts) · [Team Chatroom seed](../../examples/team-chatroom/src/zerospin/seedTeams.ts).
