# Shopping

Shopping serves at <https://shopping.zerospin.localhost/>.

| Area      | Worker                             | Pure manifest                |
| --------- | ---------------------------------- | ---------------------------- |
| Shopper   | `src/zerospin/shopper.worker.ts`   | `shopperSessionDefinition`   |
| Catalog   | `src/zerospin/catalog.worker.ts`   | `catalogSessionDefinition`   |
| Promotion | `src/zerospin/promotion.worker.ts` | `promotionSessionDefinition` |

The [Shopping app route](src/routes/_app.tsx) displays terminal session failures from its readiness gates. Its **Reload page** button calls `window.location.reload()` to start normal initialization again.

## Offline Shopping

The production client installs a service worker that caches its neutral navigation shell, built route modules, session workers, and SQLite WASM. While the browser reports online, the app waits for Clerk before opening private views. Offline, the cart, catalog, and promotion status each open from that user's own previously verified session. **Remove offline access** clears those references across Shopping tabs. The next online visit can select the active Clerk account again.

Build the client and server with `pnpm --dir examples/shopping exec vite build` from the workspace root. The generated `dist/client/shopping-offline.js` contains the cache manifest for that build. The development server uses live modules.

## Development

```sh
pnpm --filter shopping dev
```

## Development sign-in

Open [the development login URL](https://shopping.zerospin.localhost/__dev/log-me-in/morgan.intrator%40gmail.com?returnTo=/)
in your browser. Replace the email with an existing user in Shopping's Clerk
development application. The frontend needs matching development
`VITE_CLERK_PUBLISHABLE_KEY` and server-only `CLERK_SECRET_KEY` values in its
ignored `.env.local` or server environment.

This establishes a normal Clerk session without creating users or changing
Shopping permissions. `returnTo` accepts a safe path on the same origin and
otherwise falls back to `/`. The route returns 404 in production. See
[AGENTS.md](./AGENTS.md#development-sign-in) for development sign-in details.

## First-party reservation status

Apply a promotion while signed in. The reservation status panel embeds the current status and offers **Open current reservation status**. Copy that link to open the same reservation with Shopping closed. The link contains only the reservation ID.

On each GET to `/reservations/<reservationId>/status`, Shopping calls Clerk’s `authenticateRequest` and passes the session token to `promotion@1` → `shopper@1`. That Actor release declares `shoppingLogin`. After admission, `ServiceAccessApi.readResource` asks `ServiceVersionRepo.readActorResource` for the current row. The repo binds the verified `userId` to the Actor selection before matching the reservation ID. A missing or invisible reservation returns 404. The prototype evaluates the shopper’s selected rows for every GET.

Shopping handles Clerk handshake redirects and returns a signed-out top-level viewer to the sign-in page with the validated reservation path. An anonymous inline request returns 401 after any handshake. Responses use `private, no-store`. Only Clerk manages login cookies.

## Verify promotion expiry

Run `pnpm nx run zerospin:test -- examples/shopping/tests/promotion.spec.ts`
from the workspace root. The [reservations Agent](src/zerospin/agents/reservationsAgentV1.ts)
schedules expiry from committed holds. The [Promotion contract](src/zerospin/services/promotion/ExpireReservationV1.ts)
reads the reservation again at execution. The tests advance the clock beyond
ten minutes and check that a late command releases an eligible hold once.
To simulate delayed delivery, they commit a purchase or release the hold,
advance past the deadline, then push the original `{ resourceId, dueAt }`
through the System harness. The Promotion contract refuses the command
and leaves the newer state intact.

## Promotion during checkout

For a purchase with a selected reservation, `user` records a `commitPromotion` command to `promotion@1` alongside the validated quote. AggregateChain retries that same command ID if a delivery reply is lost. Both finalized execution outcomes continue through `applyPromotionCommitment`. A matching commitment can start payment, while execution failure refuses the matching preparing purchase and releases its reservation. A terminal admission refusal is logged separately and produces no checkout continuation. The read-only reservation status panel observes these changes independently. [Quote program](src/zerospin/aggregates/user/contracts/applyPurchaseQuoteV1.ts) · [Commitment continuation](src/zerospin/aggregates/user/contracts/applyPromotionCommitmentV1.ts) · [Command operation authoring guide](../../docs/content/guides/server-and-external-work.md#send-an-ordinary-command-to-another-release)

## Portless

```sh
portless get shopping.zerospin
```

## Zerospin backend

```sh
pnpm --filter shopping zerospin:dev
```

Serves the backend on `ZEROSPIN_PORT` or `12002`.

### Replay one cart across user releases

This walkthrough verifies replay across local Aggregate release Workers.
Each start builds the registered releases from the checkout.
Build the workspace CLI with `pnpm nx run @zerospin/cli:lib`, then switch to
`examples/shopping`. [`latestUserRelease`](src/zerospin/userReleaseSelection.ts)
selects the latest registered `user` release. The shopper session and the cart
command below address that release. All three releases use the same
cart models. `user@2` branches from `user@1`, and `user@3` rebuilds from
`user@2`.

1. Start with a development history that has no commands for
   `user_release_demo`. Set `latestUserRelease` to `1` and start the backend
   from `examples/shopping` using its default storage.

   ```sh
   pnpm zerospin:dev
   ```

2. In a second terminal in `examples/shopping`, set `ZEROSPIN_SYSTEM_URL` to the
   Shopping backend URL printed by that process. Run the following command once
   after the backend reports ready.

   ```sh
   ZEROSPIN_SYSTEM_URL="${ZEROSPIN_SYSTEM_URL:?Set the local Shopping backend URL}" ZEROSPIN_SECRET_KEY=sk_dev pnpm exec zerospin seed ./src/zerospin/addReleaseCartItem.ts
   ```

3. Stop the backend, set `latestUserRelease` to `2`, and run
   `pnpm zerospin:dev` again. Run the seed command once.
4. Repeat step 3 with `latestUserRelease` set to `3`. The third call addresses `user@3`, which
   evaluates both earlier commands, including the position `user@2` inherited.

Each call executes the System-only `addReleaseCartItem` contract on the same
cart and reads the resulting quantity from the addressed release. The
`user@1` and `user@2` programs add one mug per evaluation. The `user@3`
program adds two. The expected quantities are 1, 2, and 6. After the third
command replays in `user@2`, its quantity advances to 3.

## Local telemetry

Start [local Grafana](../../README.md#local-telemetry), then add
`ZEROSPIN_TELEMETRY=1` to this example's `.env.local` and restart its Zerospin
backend. A shell-only flag does not reach the Worker. If `.dev.vars` exists,
include the flag there too because Wrangler uses it instead of `.env` files.

Open <http://127.0.0.1:12300> to find traces and logs for `shopping`. Local
telemetry is disabled when the flag is absent.

## Declaration Board

From this example directory, run `pnpm studio` to open
`https://studio.shopping.localhost` through the existing HTTPS Portless proxy.
Studio listens internally on `127.0.0.1:12030` and reads this example's
`zerospin.config.ts`. This command is separate from `dev:app`; it requires no
backend process or Zerospin secret.

For a direct local listener, use `pnpm exec zerospin studio --port 12030`.
