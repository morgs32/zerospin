---
title: Store and serve Team message attachments
description: Store local seed files in R2, attach them to a Team message, and authorize each download with the viewer’s Clerk session.
order: 15
---

A Team member can open a link to a file attached to a message in their Team. If Alice sends the link to Bob, Bob’s browser sends his own Clerk cookie. The Team Actor checks his current membership and whether a message in that Team contains the attachment each time he opens it.

## Address the Team

Use a relative URL on the origin where the viewer signs in. The Team Chat app forwards requests under `/zerospin/actor/` to the System Worker. The same URL works in a link or as an image source.

```html
<a href="/zerospin/actor/team/1/red/teamMember/1/files/sample.txt"
  >Download the sample</a
>
```

The path selects Aggregate release `team@1`, instance `red`, and Actor release `teamMember@1`. The Actor matches the remaining path against `/files/:assetId`. The link contains no session token.

## Authorize before opening the stream

Declare the handler under the Actor release’s `http.GET`. Its inputs are the matched `params`, the viewer’s Fetch `request`, and a read-only `db` scoped to the addressed Aggregate instance. The handler can use these inputs without opening a connected Zerospin session.

1. Verify the session on `request` with Clerk and the application’s configured origin. Return `401` when there is no valid signed-in user.
2. Look up the verified Clerk user’s membership and the requested attachment in the addressed Team’s database. Each attachment belongs to a message through its required `messageId` relationship. All Team messages are visible to current members. Return `404` when either lookup fails. Changing `red` to `blue` only grants Bob access to attachments on Blue’s messages.
3. Run `attachmentsV1.file(attachment.assetId)` with the Actor’s R2 binding. The Media Library opens the object and returns a Fetch Response with its stored content type.

`privateHeaders` sets `Cache-Control` to `private, no-store` on each denial. The Team release declares the route as follows.

```ts
http: {
  GET: {
    '/files/:assetId': async ({ params, request, db, env }) => {
      const userId = await verifyClerkSession(request);
      if (!userId) {
        return new Response(null, { status: 401, headers: privateHeaders });
      }

      const member = Effect.runSync(
        findFirst({
          db,
          model: db.models.membership,
          where: { id: { eq: prefixId(membershipV1, userId) } },
        }),
      );
      if (!member) {
        return new Response(null, { status: 404, headers: privateHeaders });
      }
      const attachment = Effect.runSync(
        findFirst({
          db,
          model: db.models.messageAttachment,
          where: { assetId: { eq: params.assetId } },
        }),
      );
      if (!attachment) {
        return new Response(null, { status: 404, headers: privateHeaders });
      }
      return Effect.runPromise(
        attachmentsV1.file(attachment.assetId).pipe(
          Effect.provide(mediaLibraryStorage(env)),
        ),
      );
    },
  },
}
```

See the [Team Actor handler](https://github.com/morgs32/zerospin/blob/main/examples/team-chat/src/zerospin/teamMemberV1.ts) for the two lookups and the [Team Aggregate](https://github.com/morgs32/zerospin/blob/main/examples/team-chat/src/zerospin/teamV1.ts) for the membership and messaging commands.

The example uses `Cache-Control: private, no-store`. Removing a Team member takes effect on their next GET, including when they reopen a previously successful link.

## Run Team Chat locally

1. Configure Team Chat’s Clerk development instance for `https://team-chat.zerospin.localhost`. In the example’s ignored `.env`, set `VITE_CLERK_PUBLISHABLE_KEY` and the server-only `CLERK_SECRET_KEY`. The Team release allows the configured Team Chat origin by default.
2. Start the local API with `pnpm --filter team-chat zerospin:dev` and the app with `pnpm --filter team-chat dev`. The API uses the shared R2 persistence directory at `.wrangler/public-files`.
3. Run `pnpm --filter team-chat seed` with the development `ZEROSPIN_SECRET_KEY`, and two distinct, existing Clerk user IDs in `TEAM_RED_CLERK_USER_ID` and `TEAM_BLUE_CLERK_USER_ID`. The seed calls `addTeamMember` for each Team. It stores the sample text and PNG in the local bucket, then calls `sendMessage` on Red with the Red member as sender, the message body, and both returned asset IDs. The trusted seed supplies the sender ID. The command checks membership and records the message and its attachments together.
4. Open [Team Chat](https://team-chat.zerospin.localhost), sign in as Red’s member, and open the text link or view the inline image. Open the same link in a separate session signed in as Blue’s member to see the denial.

## Store an attachment from a local seed

Import `localMediaLibraryStorage` from `@zerospin/media-library/local` in the Node seed. Supply Team Chat’s binding (`PUBLIC_FILES`), bucket name (`team-chat-public-files`), and Wrangler persistence directory (`.wrangler/public-files`) using `Effect.provide`. Inside that program, store the file before submitting the command.

```ts
const assetId = yield* attachmentsV1.store({ file, assetId: 'sample.png' });
const outcome = yield* api.executeAggregateCommand(teamV1, {
  aggregateId: 'red',
  contractName: 'sendMessage',
  payload: { messageId, senderUserId, body, attachments: [{ assetId }] },
});
if (outcome.result._tag === 'Failure') {
  return yield* Effect.fail(outcome.result.failure);
}
```

The release validates the size, content type and bytes before conditionally creating the R2 object. A stable fixture ID lets the seed resume after storage succeeds and before the message is sent. Identical bytes reuse that ID. A conflict leaves the original object readable. Keep the same message ID, body, sender and ordered attachments when retrying the command.

## Browser uploads

The browser entry exports `uploadFile`. Its interface for a connected Aggregate session is `await uploadFile(session.makeActorUrl('/files'), { file })`. In a portable React component using `useSession`, check that `session.makeActorUrl` is available because the component can also run with a mock or standalone session. The connected session builds the first-party path for its selected Aggregate instance and Actor release. An authored Actor POST handler can pass the multipart request to `attachmentsV1.upload(request)` with the same storage layer used by the GET handler.

Team Chat exposes only the authorized GET. Public POST exposure awaits an upload-authority decision. Direct seed storage for hosted R2 is a follow-up covering credentials and bucket selection.
