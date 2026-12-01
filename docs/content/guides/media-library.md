---
title: Store and serve Team message attachments
description: Store local seed files in R2, attach them to a Team message, and authorize each download with the viewer’s Clerk session.
order: 15
---

Team Chatroom declares its public attachment GET in a browser-safe route map. A signed-in member can share the link. Clerk verifies the recipient’s session each time they open it.

```ts
routes.teamAttachment.href({ teamId: 'red', assetId: 'sample.png' });
// /api/teams/red/files/sample.png
```

## Authorize before opening the stream

Team Chatroom passes its Fetch router to `makeSystem({ api, ... })`. The serving `SystemWorker.fetch` forwards the original request under `/api`. The Team attachment action verifies the Clerk identity and returns 401 when verification fails. It then opens the exact Aggregate release and instance through the server SDK.

```ts
const team = await getAggregateApi(teamReleaseV1, params.teamId);
const { result } = await team.queries.findMemberAttachment({
  userId,
  assetId: params.assetId,
});
```

`AggregateVersionRepo.executeNamedQuery` runs the release’s membership and attachment lookups in one synchronous transaction. The action returns 404 for either declared failure and 500 for an unexpected lookup or RPC error. On success it streams `attachmentsV1.file(result.success.assetId)` with the System’s R2 binding. The response preserves the stored content type and private cache policy. Removing a member takes effect on their next GET.

## Run Team Chatroom locally

1. Configure Team Chatroom’s Clerk development instance for `https://team-chatroom.zerospin.localhost`. In the example’s ignored `.env`, set `VITE_CLERK_PUBLISHABLE_KEY` and the server-only `CLERK_SECRET_KEY`. The Team release allows the configured Team Chatroom origin by default.
2. Start the local API with `pnpm --filter team-chatroom zerospin:dev` and the app with `pnpm --filter team-chatroom dev`. The API uses the shared R2 persistence directory at `.wrangler/public-files`.
3. Run `pnpm --filter team-chatroom seed` with the development `ZEROSPIN_SECRET_KEY`, and two distinct, existing Clerk user IDs in `TEAM_RED_CLERK_USER_ID` and `TEAM_BLUE_CLERK_USER_ID`. The seed calls `addTeamMember` for each Team. It stores the sample text and PNG in the local bucket, then calls `sendMessage` on Red with the Red member as sender, the message body, and both returned asset IDs. The trusted seed supplies the sender ID. The command checks membership and records the message and its attachments together.
4. Open [Team Chatroom](https://team-chatroom.zerospin.localhost), sign in as Red’s member, and open the text link or view the inline image. Open the same link in a separate session signed in as Blue’s member to see the denial.

## Store an attachment from a local seed

Import `localMediaLibraryStorage` from `@zerospin/media-library/local` in the Node seed. Supply Team Chatroom’s binding (`PUBLIC_FILES`), bucket name (`team-chatroom-public-files`), and Wrangler persistence directory (`.wrangler/public-files`) using `Effect.provide`. Inside that program, store the file before submitting the command.

```ts
const assetId = yield * attachmentsV1.store({ file, assetId: 'sample.png' });
const outcome =
  yield *
  api.executeSystemAggregateCommand(teamV1, {
    aggregateId: 'red',
    contractName: 'sendMessage',
    payload: { messageId, senderUserId, body, attachments: [{ assetId }] },
  });
if (outcome.result._tag === 'Failure') {
  return yield * Effect.fail(outcome.result.failure);
}
```

The release validates the size, content type and bytes before conditionally creating the R2 object. A stable fixture ID lets the seed resume after storage succeeds and before the message is sent. Identical bytes reuse that ID. A conflict leaves the original object readable. Keep the same message ID, body, sender and ordered attachments when retrying the command.

## Browser uploads

The Media Library browser entry exports `uploadFile(url, { file })`. An application can map a System POST action that authorizes the request and passes it to `attachmentsV1.upload(request)`. Team Chatroom exposes only its private attachment GET. Its local seed stores files directly.
