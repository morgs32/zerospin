---
title: Store and serve Team message attachments
description: Store local seed files in R2, attach them to a Team message, and authorize each download with the viewer’s Clerk session.
order: 15
---

Team Chatroom owns the personal upload POST and private Team attachment GET. A completed upload records the original bytes in the app’s R2 bucket and the asset ID on the signed-in uploader’s User Aggregate. A message links to its own Team copy. The original and the Team copy have independent lifetimes.

## Authorize before opening the stream

The app verifies the Clerk session on each GET. With the verified user ID and the Team attachment ID from the route, it calls the exact Team release:

```ts
import { makeSystemApi } from '@zerospin/sdk/server';

const instance = makeSystemApi({ url: instanceUrl, secretKey });
const teamApi = instance.getAggregateApi(teamV2, params.teamId);
const result = yield* teamApi.queries.findMemberAttachment({
  userId,
  assetId: params.assetId,
});
```

The Team’s `AggregateVersionRepo` checks membership and the ready attachment in one synchronous read transaction. The app returns 401 for an invalid session, 404 when either check fails and 5xx for an infrastructure failure. On success it streams the Team object with its stored content type and private cache policy. Removing a member takes effect on their next GET.

## Run Team Chatroom locally

1. Configure Team Chatroom’s Clerk development instance for `https://team-chatroom.zerospin.localhost`. In the example’s ignored `.env`, set `VITE_CLERK_PUBLISHABLE_KEY` and the server-only `CLERK_SECRET_KEY`. The Team release allows the configured Team Chatroom origin by default.
2. Start the local API with `pnpm --filter team-chatroom zerospin:dev` and the app with `pnpm --filter team-chatroom dev`. The API uses the shared R2 persistence directory at `.wrangler/public-files`.
3. Run `pnpm --filter team-chatroom seed` with the development `ZEROSPIN_SECRET_KEY`, and two distinct, existing Clerk user IDs in `TEAM_RED_CLERK_USER_ID` and `TEAM_BLUE_CLERK_USER_ID`. The administrative seed makes each user an administrator of their own Team, stores the sample files and registers both originals on the Red author’s User Aggregate. It sends the welcome message with those asset IDs, then checks that both Team attachments are ready. A failed copy identifies the affected sample file.
4. With the dedicated development accounts configured, sign in as Red and open the seeded text attachment. Switch to Blue in the same browser and open the same attachment URL to verify the 404. [Red development sign-in](https://team-chatroom.zerospin.localhost/__dev/log-me-in/red) · [Blue development sign-in](https://team-chatroom.zerospin.localhost/__dev/log-me-in/blue)

## Invite someone to read Team attachments

Sign in as Red and invite Blue by user ID or email. Choose the member or administrator role. Red’s Team records the invitation. Users [subscribes to invitations from every Team](/handbook/aggregates-and-services#subscribe-to-an-aggregate-selection). Switch to Blue to see it in the app. Invitations expire after seven days. The example does not send email.

An email invitation can predate the account. When the recipient opens or refreshes the inbox, Users checks the signed-in user’s verified Clerk addresses. Verifying a matching address makes the pending invitation visible without another Team command. Team checks the verified address again when processing a response to an email invitation. Direct invitations match the signed-in user ID.

Choose **Accept** or **Decline** in the inbox. If the Team invitee Session is ready, you can queue either choice offline. If you see **Connect to respond**, reconnect before choosing. Only `Team.acceptInvitation` grants membership through an invitation. After the inbox shows **Accepted**, choose **Open team** to download the attachment. A queued response, a decline or an invitation revoked before acceptance leaves the file private.

## Send personal uploads to a Team

The browser can queue `sendMessage` through the signed-in member’s Actor session after the personal POST returns each asset ID. Original execution checks Team membership and commits the message with its pending attachments. Each copy verifies ownership on the sender’s User Aggregate before reading original bytes. A failed attachment leaves the message and its siblings visible. Deleting a personal original after the Team copy exists preserves the Team file.

For bucket access and retry behavior, see [Access an app-owned R2 bucket from a Team release](/handbook/external-work#access-an-app-owned-r2-bucket-from-a-team-release).
