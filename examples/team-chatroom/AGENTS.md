# Team Chatroom development

Use the configured Portless URLs. Open either link to sign in with that team’s dedicated Clerk development account. Opening the other link switches the active account in the same browser.

- [Sign in as Red](https://team-chatroom.zerospin.localhost/__dev/log-me-in/red) uses `zerospin_dev_red`. The welcome message and its two attachments are in Red.
- [Sign in as Blue](https://team-chatroom.zerospin.localhost/__dev/log-me-in/blue) uses `zerospin_dev_blue`. Blue can open its own Team and receives 404 for Red’s private attachments.

Run the app with `pnpm --filter team-chatroom dev` and its Instance with `pnpm --filter team-chatroom zerospin:dev`. The sign-in routes are development-only. Their stable links are also in `package.json` under `devSignInUrls`. Clerk tickets are issued on demand and expire after 60 seconds.

The administrative seed reads `TEAM_RED_CLERK_USER_ID` and `TEAM_BLUE_CLERK_USER_ID` from the example’s ignored `.env.local`. Keep the local Instance and seed on the same `.wrangler/public-files` bucket persistence.
