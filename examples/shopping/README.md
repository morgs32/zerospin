# Shopping

Shopping serves at <https://shopping.zerospin.localhost/>.

| Area        | Worker                               | Pure manifest                  |
| ----------- | ------------------------------------ | ------------------------------ |
| Shopper     | `src/zerospin/shopper.worker.ts`     | `shopperSessionDefinition`     |
| Catalog     | `src/zerospin/catalog.worker.ts`     | `catalogSessionDefinition`     |
| Marketplace | `src/zerospin/marketplace.worker.ts` | `marketplaceSessionDefinition` |

The [Shopping app route](src/routes/_app.tsx) displays terminal session failures from its readiness gates. Its **Reload page** button calls `window.location.reload()` to start normal initialization again.

## Offline Shopping

The production client installs a service worker that caches its neutral navigation shell, built route modules, session workers, and SQLite WASM. While the browser reports online, the app waits for Clerk before opening private views. Offline, the cart, catalog, and Marketplace history each open from their previously verified sessions. **Remove offline access** clears those references across Shopping tabs. The next online visit can select the active Clerk account again.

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

On each GET to `/reservations/<reservationId>/status`, Shopping calls Clerk’s `authenticateRequest` and passes the session token to `marketplace@1` → `shopper@1`. That Actor release declares `shoppingLogin`. After admission, `ServiceAccessApi.readResource` asks `ServiceVersionRepo.readActorResource` for the current row. The repo binds the verified `userId` to the Actor selection before matching the reservation ID. A missing or invisible reservation returns 404. The request evaluates the shopper’s selected rows each time.

Shopping handles Clerk handshake redirects and returns a signed-out top-level viewer to the sign-in page with the validated reservation path. An anonymous inline request returns 401 after any handshake. Responses use `private, no-store`. Only Clerk manages login cookies.

## Verify promotion expiry

Run `pnpm nx test shopping -- --project node examples/shopping/tests/promotion.spec.ts`
from the workspace root. The [Marketplace Service hook](src/zerospin/services/marketplace/marketplaceServiceReleaseV1.ts)
schedules expiry at the stored deadline and cancels it when the hold ends. Marketplace’s
[expiry contract](src/zerospin/services/marketplace/ExpireReservationV1.ts)
reads the reservation at execution and checks its status, recorded deadline
and the current time before marking the hold expired. A stale expiry leaves
a commitment intact. A repeated expiry leaves the already expired row intact.

## Apply or remove a promotion offline

Shopping stages `applyPromotion` or `removePromotion` on the User Aggregate
while offline. After sync, User updates the cart selection and records
`Marketplace.reservePromotion` or `Marketplace.releasePromotion` in the same
transaction. The Marketplace shopper Session observes that shopper’s committed
reservation separately from the cart selection. A selected promotion stays
pending until Marketplace records a grant or denial. Removing the selection
keeps the reservation reference available to observe the release after sync.
The ten-minute hold starts
at grant and stops consuming capacity at its deadline, even while the Service’s
expiry command is still pending.

## Check out offline

The Checkout button shows the maximum total the shopper will authorize. Checkout
stages the displayed line and product IDs, editable quantities, promotion
selection and reservation reference under one submission ID. When User
executes the command, it validates the entire batch against the editable
cart. A changed line or selection leaves the cart available for review.

User moves those quantities into a pending submission and records
`Marketplace.placeOrder` in the same transaction. Other quantities stay in
the same editable cart. Marketplace prices the frozen quantities from its
current catalog, checks promotion capacity and saves a Checkout with the
authorized and revised terms. When the terms are met, the same transaction
creates the Order and records its payment request. A Checkout can also record
a refusal without an Order. Either committed decision lets the private
`User.finishCartSubmission` continuation remove the matching pending batch
while payment runs separately. User keeps the used submission ID so a later
command cannot attach new quantities to an earlier Checkout.

User's recorded Marketplace deliveries follow the source command and operation
positions. A lost reservation reply holds placement behind the original
reservation. A lost placement reply keeps the batch pending until delivery
recovers the original outcome. If Marketplace definitively refuses admission
or execution fails before commit, `User.finishCartSubmission` retains the batch
and saves its own command ID as `submissionFailureId`.

The cart offers **Retry checkout** for a failed handoff. It stages
`User.checkout` for the same cart and submission with that failure ID as
`retryOf`. User consumes the ID and records placement with the stored batch in
one transaction. Each new failure gets a new ID, so another device's retry
against an earlier failure expires even if placement fails again.

Marketplace history shows the signed-in shopper their synchronized Checkout
decisions and Orders, including when the cart is empty or the browser is
offline.

### Settle and retry payment

Marketplace records the agreed total, promotion capacity commitment and payment
key before `ShoppingProviders.pay` runs. The private `finishPayment` continuation
matches the active request and its amount. Matching paid evidence redeems the
commitment and makes the Order eligible for tracking. A definitive decline
preserves the original hold for any remaining time. A lost reply or unusable
response leaves capacity committed and shows **Payment needs reconciliation**.

The shopper can stage **Retry payment** from a declined Order while offline.
Marketplace checks the shopper's ownership and consumes the current decline ID
on execution. A retry uses a new payment key for the same Order and agreed
total. If the hold expired, Marketplace checks capacity again. When all uses
are held, committed or redeemed, Marketplace keeps the cancelled Order in
history and saves the cancellation decision on the frozen Checkout.

### Authorize another checkout

After a refusal or cancellation, the shopper can select a promotion or choose
none and enter a new maximum in Checkout history, even offline. The form stages
`Marketplace.retryCheckout` with the synchronized Checkout's current decision
ID. Marketplace verifies ownership and that exact decision, then reprices the
frozen items under the new terms in the same transaction. It checks for a live
hold for the Checkout's shopper, cart and chosen promotion. Another refusal
replaces the decision ID, so a queued approval from another device expires.
A successful placement creates a new Order and payment request. Earlier
cancelled Orders remain visible in the same Checkout's history.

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
