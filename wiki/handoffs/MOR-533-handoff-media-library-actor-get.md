# Team Actor GET and the System declaration

**Date** 2026-11-29  
**Focus** Where’s my `system.ts` file?

## Current handoff

1. Local `main` commit `9bfcad2` reduced the example to a public Actor GET. Browser verification displayed the streamed file, its bytes matched the seeded R2 object, and a missing key returned 404. The earlier private-read design and review below are historical.
2. The next chat should locate Team’s authored System declaration and explain its placement. Team currently calls `makeSystem(...)` inline in [zerospin.config.ts](../../examples/team-chatroom/zerospin.config.ts). Compare that with Shopping’s [system.ts](../../examples/shopping/src/zerospin/system.ts) and [zerospin.config.ts](../../examples/shopping/zerospin.config.ts).
3. The open question is whether Team should follow Shopping’s file layout. The requested next step is an explanation.

## Suggested skills for this question

1. `$use-morgs32-wiki-patterns` for declaration ownership and file naming.

## Historical MOR-533 handoff

## Goal

Let the message UI use the same URL for an inline image and a copied link. On each fresh GET, the Team Actor release checks that the viewer can read the message and that the message still references the requested asset.

## Authoring example

1. Declare the endpoint on the Team Actor release. The read-only `db` applies the viewer’s Team Actor selections to current committed state. In this example, the message stores its references in `attachmentAssetIds`.

   ```ts
   http: {
     GET: {
       '/messages/:messageId/attachments/:assetId': async ({ params, db }) => {
         const message = await db.query.message.findFirst({
           where: { id: { eq: params.messageId } },
         });
         const assetId = message?.attachmentAssetIds.find(id => id === params.assetId);
         if (!assetId) return new Response(null, { status: 404 });

         return attachmentsV1.file(assetId);
       },
     },
   },
   ```

2. Build the link from the Team session. The path identifies the message and the particular attachment. If Alice copies the URL to Bob, the GET evaluates Bob’s view of that message.

   ```tsx
   const src = session.url('/messages/:messageId/attachments/:assetId', {
     messageId,
     assetId,
   });
   return <img src={src} alt="Message attachment" />;
   ```

## Where the Team read ends

`attachmentsV1.file(assetId)` constructs an internal descriptor synchronously. The Team database read closes before `attachments@1` checks readiness, resolves the stored R2 object key, and opens the stream. This keeps the message-reference rule in the Team Actor release and the object-storage details in the Media Library release.

## Next design pass

1. Trace the example from `session.url(pattern, params)` to the exact Team instance and Actor release. Identify where the pattern is matched and its parameters become available to the handler.
2. Trace how the descriptor crosses from the completed Team read to `attachments@1`. Keep readiness, object-key lookup, and streaming behind the Media Library interface.
3. Walk through removal and reuse. If the message drops the reference, a fresh GET returns 404 before any R2 read. Another visible message that still references the same asset can continue serving its own attachment link.

## Suggested skills

1. `$codebase-design` — review the interface from the two callers above and trace the implementation behind `attachmentsV1.file(assetId)`.

## Pointers

1. [MOR-533, canonical spec and acceptance scenarios](https://linear.app/morganatwork/issue/MOR-533/serve-private-media-library-attachments-through-an-actor-release-get)
2. [Media Library declarations and release ownership](../glossary.md#media-library-design)

## Implementation review on local main

1. Review `9164631..3952fcb`. Commit `876e00e` introduced team-chatroom and `3952fcb` added attachments. Use the code-review skill for both repository standards and MOR-533 acceptance.
2. Trace the Vite dev/preview adapter in `teamHttpPlugin.ts` into the Fetch handler in `teamHttp.server.ts`. Compare with the TanStack Start routes in tic-tac-toe and identify which integration code the example actually needs.
3. Compare the flat layout with Shopping’s `src/zerospin/`. Check filenames against exports, especially `team.ts`, `session.ts`, and `messageV2.ts`. Recommend specific moves, splits, or deletions with evidence.
4. Browser verification completed. Alice uploaded Nala_logo.png through the picker with Only me selected. The copied URL displayed the 297 × 100 image for Alice. Bob’s separate incognito session omitted the post and returned 404 for the same URL.
