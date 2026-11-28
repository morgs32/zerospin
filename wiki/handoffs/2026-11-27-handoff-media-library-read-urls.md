# Handoff for Media Library read URLs

**Updated** 2026-11-28

**Focus** Continue the Media Library design interview. Decide how a private image GET identifies the app resource displaying an asset. Implementation is pending.

## Goal

Let an app render a private asset with `<img src={url}>`. The app opens its Zerospin session through the same first-party host that serves private images. The URL identifies the asset. The browser sends the viewer’s own cookie on the image GET, and the app author decides whether that viewer may read it.

## Done

1. **Agreed copied-link behavior.** When Alice sends Bob an image URL, Zerospin authenticates Bob from his cookie. The app’s read policy decides whether Bob may see that asset. An anonymous or unauthorized GET receives no private bytes.
2. **Proposed read flow.** Session setup issues a short-lived, HttpOnly media-read cookie. The synchronous helper `avatars.url({ session, assetId })` builds the address locally. On the image GET, Zerospin resolves the viewer’s Actor grant, and `avatars@1` checks the ready asset and runs `authorizeRead({ viewer, asset })` before streaming through `env.AVATARS`. A proposed `Cache-Control: private, no-store` response makes subsequent image requests check the policy again.
3. **Uploader and assignment.** An upload produces a ready, unattached asset with `uploadedByUserId` from the verified upload session. Each assignment requires the original uploader and permission to change the receiving Aggregate or Service. Its authored command stores the reference. These rules also govern reuse. The current username demo’s `ownerAggregateId` belongs to its earlier implementation. [Media Library design](../glossary.md#media-library-design) · [Current demo handler](../../examples/username/src/avatarApi.ts)

## Remaining

1. Start with Bob viewing a workspace logo that Alice uploaded and assigned. His cookie identifies Bob. The asset identifies Alice as uploader. The app needs to identify the workspace, check Bob’s access to it, and verify that it still references this asset as its logo. Ask whether the caller should pass app-defined read context in the URL or the app should resolve the reference itself. A resource ID supplied by a caller is a lookup key; the app must verify the stored reference and viewer access.
2. Specify cookie issuance on the shared first-party host and how the GET reaches the correct Service release.
3. Carry the decisions into the Media Library spec when requested. For eventual verification, use the same copied URL with two viewers who have different access and check the result after avatar replacement.

## Suggested skills

1. `$grill-me` — settle one remaining API decision at a time.
2. `$to-spec` — capture the agreed interface and acceptance behavior when the design is ready.

## Pointers

1. [Media Library design](../glossary.md#media-library-design)
2. [Private image delivery research](../research/private-media-reads.md)
3. [MOR-520, the related username example](https://linear.app/morganatwork/issue/MOR-520/demonstrate-an-assets-service-with-avatar-photo-upload-in-the-username)
4. [Username example verification handoff](MOR-520-handoff-username-avatar.md)

## Open decisions

1. How does the GET identify the profile or workspace displaying this asset? The uploader and viewer can each differ from the resource whose policy governs the read.
2. Once that is settled, which verified viewer fields and app-owned query dependencies should `authorizeRead` receive? Supplying queries through the release’s Effect Layer was proposed.
3. How does the image endpoint receive a cookie for the intended viewer, and how do its scope, expiry, and sign-out behavior follow that viewer’s session?
