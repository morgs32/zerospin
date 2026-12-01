# Passing Aggregate query capabilities to a Cloud API action

**2026-11-30** · Design research

Team Chatroom needs to ask the `team@1` AggregateVersionRepo for one Team whether the verified Clerk user may read an attachment. I would have that Repo issue a native `RpcTarget` with a `findMemberAttachment(input)` method. The Instance resolves the release and Team once when it issues the capability. The action then calls the method on the returned stub. [Team Chatroom action](../../examples/team-chatroom/src/zerospin/api.ts) · [Team release](../../examples/team-chatroom/src/zerospin/teamV1.ts)

## The closest existing path

1. `AggregateVersionChain` calls `env.INSTANCE_ROUTER.openAggregateAgentProjection({ aggregateId, agentName, agentVersion })`. The CLI installs the `InstanceRouter` entrypoint binding with the owner release in its props. [Caller](../../packages/system-worker/src/AggregateVersionChain/AggregateVersionChain.ts) · [Binding](../../packages/cli/src/makeWranglerConfig.ts)
2. `InstanceRouter` reads the release from `this.ctx.props`, derives `systemId`, and opens the addressed `AggregateAgentVersionRepo`. It returns `await repo.agentVersionChainFanoutSubscriber(source)`. The router hands the caller the capability issued by that Repo. [InstanceRouter](../../packages/system-worker/src/InstanceRouter.ts)
3. `AggregateAgentVersionRepo` checks the supplied system, Aggregate name, version and ID against its own key. It returns `new AgentProjectionReceiver(...)`. This is a native `cloudflare:workers` target with one public method, `receive(page)`. Its private function runs against that Repo's database and enrollment state. [Issuer](../../packages/system-worker/src/AggregateAgentVersionRepo/AggregateAgentVersionRepo.ts) · [Receiver](../../packages/system-worker/src/projection/AgentProjectionReceiver.ts)
4. `makeFanoutQueue` calls `receiver.receive(delivery)` and disposes the stub on exit. Workers RPC also supports returning an object containing stubs and disposing them together with `using`. [Caller and disposal](../../packages/system-worker/src/makeFanoutQueue/makeFanoutQueue.ts) · [Cloudflare RPC lifetime](https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/)

For method construction, `makeRpcApi` already installs one callable prototype method per declaration and checks for reserved or colliding names. It imports `RpcTarget` from `capnweb`; `AgentProjectionReceiver` imports the native Workers class. For Worker-to-Durable-Object calls, use the native class and apply the existing prototype-declaration pattern. Cloudflare exposes prototype methods on a native target and keeps its instance fields private. [Method builder](../../packages/system-worker/src/makeRpcApi/makeRpcApi.ts) · [Repository pattern](../patterns/rpc/schema-backed-capabilities.ts) · [Workers RPC visibility](https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/)

## What Team Chatroom does today

`getAggregateApi(teamV1, teamId)` derives `systemId` from `SYSTEM_REPO`, resolves the complete Repo stub, then constructs a local object whose functions close over a query name. Calling `team.queries.findMemberAttachment(input)` invokes `repo.executeNamedQuery('findMemberAttachment', input)`. The Repo looks up the declaration, decodes its input, and runs its synchronous Effect against `makeContractReadDb` inside `ctx.storage.transactionSync`. It returns the query's Success or Failure. The full Repo interface also includes `getRepoTableRows` and command delivery methods. [SDK](../../packages/sdk/src/server/getAggregateApi.ts) · [Identity](../../packages/system-worker/src/workerConfiguration/getInstanceSystemId.ts) · [Repo execution](../../packages/owner-release-worker/src/AggregateVersionRepo/AggregateVersionRepo.ts) · [Repo RPC surface](../../packages/system-worker/src/AggregateVersionRepo/types.ts)

## Applying that pattern

I would give the API action access to an Instance-scoped issuer. The SDK would ask the issuer for `team@1` and `teamId`, using the name and version from the release declaration. The issuer would use its trusted Instance identity and the deployment's exact owner release to open the addressed Repo. Inside that Repo, build a native queries target whose prototype has one method per query declared on the release. Bind each method directly to its query definition and retain the Repo's database and transaction access privately. Have the issuer return `{ queries }` in one RPC result. In the API Worker, `team` is that result object and `team.queries` is the remote stub. The grouping costs no second RPC acquisition and disposal of the result releases the stub. The shape follows the projection handoff and the existing SDK return type. [InstanceRouter](../../packages/system-worker/src/InstanceRouter.ts) · [SDK](../../packages/sdk/src/server/getAggregateApi.ts) · [Aggregate release entrypoint](../../packages/owner-release-worker/src/AggregateReleaseWorker.ts)

```ts
// Proposed API Worker call after Clerk verification
using team = await getAggregateApi(teamV1, teamId);
const { result } = await team.queries.findMemberAttachment({ userId, assetId });
```

The public RPC method handles input decoding at its boundary and runs the captured query definition in the Repo's synchronous read transaction. The action receives the existing authored outcome. Clerk verification still belongs to the action. The capability grants the release's declared queries on the chosen Team; it does not authenticate the supplied `userId`. The `findMemberAttachment` implementation checks membership and attachment existence before the action reads the selected object through `PUBLIC_FILES`. [Query and membership check](../../examples/team-chatroom/src/zerospin/teamV1.ts) · [Clerk verification and file response](../../examples/team-chatroom/src/zerospin/api.ts) · [Bucket declaration](../../examples/team-chatroom/src/zerospin/modules/attachmentsV1.ts)

This is a proposed query boundary. Cloud's current CLI sends owner and selected Agent executables. Its receiver verifies the Instance key and System name and replies with the submitted bytes' digest. Installing the customer API Worker and wiring its issuer remain Cloud deployment work. [CLI submission](../../packages/cli/src/deploy/deployCloud.ts) · [Cloud receiver](../../../cloud/apps/app/src/server/receiveCloudBundle.server.ts)
