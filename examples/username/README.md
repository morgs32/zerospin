# Username example

Each `user` aggregate stores a single row, `usr_user`. On a hosted release,
`userActorV1.session.initialize` reads that row and returns the payload for `createUser` when it is
missing. The hosted session exposes `updateUsername`. The connected avatar Actor verifies an expiring signed Storybook credential for the demo user and checks the requested Aggregate address.

## Storybook

From the workspace root, run:

```sh
pnpm nx run @zerospin/username-example:storybook
```

Open [Username Storybook](https://username.zerospin.localhost/) in Chromium.
The standalone session uses a SharedWorker and local SQLite. Story setup
stages `createUser` once for the new aggregate. Enter a name and select **Save**
to see the greeting. Submit a blank or whitespace-only name to store null and
clear the greeting.

## Connected avatar example

From `examples/username`, run `pnpm zerospin:dev` and wait for the SystemSpec to be accepted. Run the Storybook target above in a second terminal. Its Vite middleware serves the avatar API with a persistent local R2 binding. Open [Username / Avatar / Connected](https://username.zerospin.localhost/?path=/story/username-avatar--connected). All visitors to this local story share the demo user `avatar-demo`. Storybook signs credentials for `usr_user` at `POST /avatar/session`. Starting the example’s Zerospin backend prepares the ignored signing key and supplies its public key to the Actor.

Save a username, choose a PNG, JPEG or WebP photo up to 5 MiB, and select **Upload photo**. Reload to see the saved profile. Selecting another file starts a new upload. Retrying the same selection reuses its asset ID.

The avatar API reserves metadata through the Assets Service, writes the bytes to local R2, and marks the asset ready. Only then does it execute `setAvatar` on `user@2`. This release rebuilds from `user@1` command history and owns one current avatar reference per Aggregate alongside the existing username row. Reads check the selected asset and its owner before streaming it. Replacing an avatar retains the previous object.
