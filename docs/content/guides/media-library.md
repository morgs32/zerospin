---
title: Serve private message attachments
description: Use a Team Actor GET to check the viewer’s current message access before serving a file from R2.
order: 15
---

## Configure the library

Team chat declares a named Service with `defineMediaLibrary({ name: 'attachments' })` from
`@zerospin/media-library/browser`. Its server passes that declaration to
`makeMediaLibraryV1` from `@zerospin/media-library/server`, specifying the R2
binding name, maximum byte count, and accepted content types. Register the
result as `services.attachments.releases[1]` and declare the physical bucket
in `wrangler.r2_buckets`. [Team chat configuration](https://github.com/morgs32/zerospin/blob/main/examples/team-chat/zerospin.config.ts)

## Upload and post

The picker submits a file, message text, and visibility to the app’s first-party
backend. **Everyone in this Team** is the default. **Only me** limits the message
to its author. The backend derives the author from the viewer’s username cookie,
the example’s plain credential. Use your app’s existing login to identify the
viewer in an application with authenticated accounts.

The backend uses its System credential to upload to the exact library release.
The release validates the file and writes it to R2. The backend executes
`registerAsset` to record the uploader, content type, object key, and readiness.
After the successful outcome it executes the Team release’s `postAttachment`
command with the asset ID. Reusing an uploaded asset requires matching its
stored uploader to the viewer. [Upload and message assignment](https://github.com/morgs32/zerospin/blob/main/examples/team-chat/src/teamHttp.server.ts)

## Declare the GET on the Actor release

Use the same Team Actor selection for the connected chat and its attachment
GET. Team chat selects a message when it is shared or its author matches the
admitted viewer’s `userId`. The GET checks the stored reference each time.

```ts
http: {
  GET: {
    '/messages/:messageId/attachments/:assetId': async ({ params, db }) => {
      const message = await db.query.message.findFirst({
        where: { id: { eq: params.messageId } },
      });
      const storedAssetId = message?.attachmentAssetIds.find(id => id === params.assetId);
      if (!storedAssetId) return new Response(null, { status: 404 });
      return attachmentsV1.file(storedAssetId);
    },
  },
}
```

The default cache policy is `private, no-store`. The release can set
`http.cacheControl[pattern]` for successful responses. Team chat uses
`private, no-cache` so the browser revalidates access before reusing bytes.
A ready asset missing from R2 returns a generic 500 with `Cache-Control: no-store`.
The library logs its asset ID and object key internally.

![Attachment GET sequence showing the Team read closing before the Media Library opens R2.](/assets/media-library-read.svg)

## Render or copy the same link

```tsx
const src = session.url('/messages/:messageId/attachments/:assetId', {
  messageId: message.id,
  assetId,
});
return <img src={src} alt="Message attachment" />;
```

Use the same `src` for an anchor, or copy `new URL(src, location.href).href`.
The first-party host forwards the opening viewer’s credentials and the
session declaration to Zerospin. The URL contains the Team instance and release
address, message ID, and asset ID. Bob can open Alice’s shared attachment with
his own login. Opening her **Only me** attachment returns 404. Removing a reference
invalidates that message’s link while another visible message can still reference
the same file. [Team Actor release](https://github.com/morgs32/zerospin/blob/main/examples/team-chat/src/teamV2.ts)
