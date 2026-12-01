# Media Library uploads from a seed script

**Date** 2026-11-30  
**Focus** Design how a Zerospin seed can use `attachments.upload()` and pass the returned asset ID to `sendMessage`.

## Goal

A Team Chatroom seed should be able to read a sample file, upload its bytes to the named Media Library, and attach the resulting asset to a message. Work out whose authority the upload uses and who owns the asset. Morgan requested a one-decision-at-a-time design interview.

## Done

1. PR #4 at `93a1178` defines `addTeamMember`, `removeTeamMember`, and `sendMessage`. The seed sends one message with two attachments. The domain-modeling guidance in that PR applies here. Uploading bytes and sending a message are separate actions.
2. At that PR head, the development startup script writes two objects directly to local R2 with Wrangler. The seed supplies their keys as `assetId` values. The Media Library exposes a read descriptor through `.file(assetId)`. Its browser entry exports `defineMediaLibrary`.
3. The seed CLI obtains an administrative `ISystemApi` with a System secret key and passes it to `ISeedProgram`. The glossary’s upload design uses an authenticated Actor session, an exact upload grant, and a verified user ID for the uploader. How a seed obtains upload authority is open.

## Remaining

1. Verify the current seed and upload APIs, including changes since the PR snapshot. Consult MOR-520 for earlier upload design and MOR-537 for the Team Chatroom read flow.
2. Start with one concrete case. A seeded Team member sends a message with a sample photo. Who should the Media Library record as its uploader, and what credential proves that identity? Compare an authenticated Actor upload with a System-authorized upload according to the answer. The prior chat suggested the Actor path because it exercises the same ownership rules as the picker. Morgan has not selected a path.
3. Once authority is settled, sketch the calls for reading a file in the seed, obtaining a ready asset ID, and submitting the message. Then walk through rerunning the seed after upload succeeds and message submission fails.

## Suggested skills

1. `$grill-me` with `$grill-with-docs` for the interview. Verify facts first, recommend an answer with its trade-off, and wait after each material question.

## Pointers

1. [Team Chatroom PR #4](https://github.com/morgs32/zerospin/pull/4) and [the reviewed message seed](https://github.com/morgs32/zerospin/blob/93a1178b64b69ef5dfd2a3a9211c9b610a20477b/examples/team-chat/src/zerospin/seedTeams.ts).
2. [Seed CLI authentication and invocation](../../packages/cli/src/seed/seedFn.ts) and [seed program signature](../../packages/core/src/systemApi/ISeedProgram.ts).
3. [Media Library design and uploader attribution](../glossary.md#media-library-design) and [the release implemented at the PR head](https://github.com/morgs32/zerospin/blob/93a1178b64b69ef5dfd2a3a9211c9b610a20477b/packages/media-library/src/server.ts).
4. [MOR-520, avatar uploads](https://linear.app/morganatwork/issue/MOR-520) and [MOR-537, Team file reads](https://linear.app/morganatwork/issue/MOR-537). The seed upload API is a follow-up design question.

## Open decisions

1. Which principal may upload from the seed, and how is asset ownership attributed?
2. What call and credentials should a seed author supply for the selected authority?
3. What stable asset identity and retry behavior let a seed resume between upload and message creation?
