# Handoff for Media Library read URLs

**Date** 2026-11-27

**Focus** Finish the author-facing read API for private media. Implementation is pending.

## Goal

Let an app render a private asset with `<img src={url}>`. The app exposes a first-party URL for private media reads. The URL identifies the asset. The browser sends the viewer’s own cookie on the image GET, and the app author decides whether that viewer may read it.

## Done

1. **Agreed copied-link behavior.** When Alice sends Bob an image URL, Zerospin authenticates Bob from his cookie. The app’s read policy decides whether Bob may see that asset. An anonymous or unauthorized GET receives no private bytes.
2. **Proposed read flow.** Session setup issues a short-lived, HttpOnly media-read cookie. The synchronous helper `avatars.url({ session, assetId })` builds the address locally. On the image GET, Zerospin resolves the viewer’s Actor grant, and `avatars@1` checks the ready asset and runs `authorizeRead({ viewer, asset })` before streaming through `env.AVATARS`. A proposed `Cache-Control: private, no-store` response makes subsequent image requests check the policy again.
3. **Username example.** The author could check profile visibility and whether the User Aggregate still selects this asset as its avatar. The current demo checks the selected asset, readiness and ownership. Cookie issuance, the read grant and the release hook are design work. [Current demo handler](../../examples/username/src/avatarApi.ts) · [Media Library design](../glossary.md#media-library-design)

## Remaining

1. Specify how the first-party media endpoint obtains the viewer’s cookie during session setup and how the GET reaches the correct Service release.
2. Show one concrete username policy, including how it obtains the viewer identity and reads the User Aggregate’s selected avatar.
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

1. Should apps that use private media also route session setup through the first-party media host so its response can set the cookie there?
2. Which authenticated fields and query capability should `authorizeRead` receive so the author can express profile visibility?
3. How does the image endpoint receive a cookie for the intended viewer, and how do its scope, expiry, and sign-out behavior follow that viewer’s session?
