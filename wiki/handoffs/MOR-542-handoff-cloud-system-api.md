# App-owned endpoints, Aggregate queries, and Team Chatroom attachments

**Date** 2026-12-01  
**Focus** Continue Morgan’s design interview toward a spec. The parent chat owns implementation and verification.

## Goal

Settle how an app server calls an exact Aggregate release’s authored queries from outside the Zerospin runtime. Use Team Chatroom’s private attachment GET, personal upload POST, and browser Actor session as the end-to-end case. [MOR-542](https://linear.app/morganatwork/issue/MOR-542/replace-actor-http-with-system-api-routing-add-server-side-aggregate) is in progress and describes the earlier `system.api` approach. The design interview has overtaken that portion of the issue.

## Done

1. Morgan chose app-owned HTTP endpoints in local development, self-hosted deployments, and Cloud. Retire `system.api` everywhere. The app server can use the existing Instance secret. Morgan wants RPC targets exposing declared methods such as `team.queries.findMemberAttachment({ userId, assetId })`. The separate Cloud API Worker proposal is superseded.
2. The [Media Library glossary entry](../glossary.md#media-library-design) records the agreed storage, upload, personal library, offline send, Team copy, and deletion behavior. The last answer settled that a sender may attach only their own original uploads. A Team member’s ability to download a copy gives them no right to use that copy’s ID in another message.
3. Current source still serves the [authored GET](../../examples/team-chatroom/src/zerospin/api.ts) in SystemWorker. The example uses a [Vite proxy](../../examples/team-chatroom/vite.config.ts). TanStack Start is the intended app host. The [SDK helper](../../packages/sdk/src/server/getAggregateApi.ts) currently resolves the Repo inside the Worker runtime. The [external Cloud app caller](../../../cloud/apps/app/src/server/receiveCloudBundle.server.ts) demonstrates authenticated HTTP reads. These findings are design inputs. Implementation of the new flow is pending.

## Open decisions

1. **Start here.** Alice queues a message with two asset IDs. One is hers and one belongs to Bob. The Team holds membership and message state, while the User Aggregate holds personal asset IDs. Should Alice’s text and valid attachment survive, with the other attachment marked failed, or should this invalidate the whole send? Recommend per-attachment failure with ownership verified before copying any bytes for that attachment. Explain that all-or-nothing rejection requires establishing authority for every source before the message becomes visible. An own-source check is required either way. Distinguish misuse from the already agreed case where Alice deletes her own original before copying.
2. Trace the external copy across the app and Zerospin. Establish where the copy endpoint gets authenticated caller authority and the sender’s verified identity, how it verifies the original belongs to that sender, and how it recognizes an already completed copy after a lost reply. Keep credentials out of retained command and operation payloads. Resolve ordinary implementation mechanics from source and ask Morgan about behavior only where there is a real choice.
3. Close the server SDK and cutover scope. A proposed call sequence is Instance URL and secret → existing Cap’n Web gateway → query capability for the addressed Aggregate release and ID → declared query on its AggregateVersionRepo. Validate HTTP batching and the native RPC handoff separately. Decide how the existing seed creates representative data once the browser command derives its sender from Actor claims. Check the remaining MOR-542 scope when reconciling the eventual spec.

## Suggested skills

1. `$grill-with-docs` for one decision at a time. Lead with the concrete next case and recommendation. Carry settled choices forward and update the glossary as needed.
2. `$use-morgs32-wiki-patterns` for repository RPC and command conventions.
3. `$to-spec` once the design is settled and Morgan asks for the canonical Linear spec.

## Pointers

1. [Authored Aggregate query](../glossary.md#authored-aggregate-query) · [RPC capability research, including the superseded Cloud placement](../research/cloud-aggregate-query-rpc-targets.md) · [HTTP batch SDK](../../packages/core/src/utils/getApi/getApi.ts).
2. [External work and ordinary continuation contracts](../../docs/content/handbook/external-work.md) · [Team command and membership check](../../examples/team-chatroom/src/zerospin/contracts/sendMessageV1.ts) · [Team query](../../examples/team-chatroom/src/zerospin/teamV1.ts).
3. [User Actor identity and private selections](../../examples/shopping/src/zerospin/aggregates/user/actors/userActorV1.ts) · [Team Chatroom seed](../../examples/team-chatroom/src/zerospin/seedTeams.ts).
