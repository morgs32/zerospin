---
title: Stream a public file from an Actor GET
description: Match a file key in an Actor GET pattern and stream the existing R2 object.
order: 15
---

The Team example serves a public text file from R2. Its `teamMember@1`
Actor release declares one route. Zerospin supplies the value captured by
`:assetId` to the handler.

```ts
http: {
  GET: {
    '/files/:assetId': ({ params }) => attachmentsV1.file(params.assetId),
  },
}
```

`attachmentsV1.file(...)` identifies the object key and the exact Media
Library release. For `/files/sample.txt`, `attachments@1` reads
`sample.txt` from its `PUBLIC_FILES` bucket and returns the R2 body as a
stream with the object's stored content type. A missing object returns 404.
The endpoint is public, so its bucket should contain only files intended for
public access.

From the repository root, run `pnpm --filter team-chat zerospin:dev`.
The example seeds its local R2 bucket with the checked-in sample. Open the
file on the configured development API, including the Aggregate and Actor
release names and versions in the path.
[Open sample.txt](https://api.team-chat.zerospin.localhost/zerospin/actor/team/1/teamMember/1/files/sample.txt)
