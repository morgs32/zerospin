# Native Aggregate sessions

`@zerospin/native` provides the JavaScript entry and Swift package for an
application that runs Aggregate sessions inside JavaScriptCore. For the runtime
flow, storage ownership and recovery guarantees, see
[session hosts and storage](../../docs/content/handbook/session-hosts.md).

## Embed an application session

Bundle the application's JavaScript entry as an IIFE named `ZerospinApp`.
Include the bundle as an application resource and add the installed package's
`swift/` directory as a local dependency in Xcode. Swift loads the JavaScriptCore
bootstrap before the application entry and holds its storage directory lease
until disposal. Give independent sessions separate directories.

- **Connected.** [`makeNativeSession`](src/makeNativeSession.ts) resolves with
  initialized controls for a checked Aggregate session definition. Provide
  `apiUrl`, `publishableKey`, `localAccountId`, `aggregateId`, the complete
  expected `identity` and `credentials`. `AggregateAccessApi.openSession`
  verifies the identity. `AggregateSessionApi.createWebSocketTicket` supplies
  the bindings for protected command fields. Omit those fields when staging
  a command, including when their values would match. The Swift
  [`Session`](../swift/Sources/Zerospin/Session.swift) exposes `initialize`,
  `stage`, `suspend`, `resume`, `pushNow`, `clearAuthentication` and `dispose`.
  Observe `snapshotJSON`, `failure` and `isInitialized`. Concurrent initialization
  can share a task only for the same decoded configuration and standardized
  bundle URL. The loaded URL stays fixed for that Swift instance. Disposal is
  terminal. A new identity needs its first snapshot from
  `AggregateSessionApi.getSnapshot` before offline use.
- **Standalone.** [`makeNativeStandaloneSession`](src/makeNativeStandaloneSession.ts)
  needs a Standalone definition, a fixed `aggregateId` and an explicit local
  `identity` matching the definition. Export `initialize`,
  `submit` and `dispose` from the entry. Call `execute` on the Swift
  [`StandaloneSession`](../swift/Sources/Zerospin/StandaloneSession.swift) and
  read the updated `snapshotJSON`. Keep contract reads synchronous. Suspension
  fails execution with `program-must-be-synchronous` and rolls back the Node
  transaction.

Both modes use the host SQLite driver. Use programs that need no additional
application services. Check [connected storage preflight](src/preflightConnectedNativeStorage.ts)
and [replica acquisition](src/openPersistentAggregateReplica.ts) for the supported
formats. An incompatible nonempty file requires explicit intervention. The
browser's migration policy does not apply to Native stores.

## Package an iPhone System

[`createNativeSystem`](src/createNativeSystem.ts) runs ordinary System-granted
commands in the installed iPhone host. Follow the
[CLI packaging instructions](../../docs/content/reference/cli.md#package-an-iphone-system)
for the archive format and supported declarations. The host cannot replace an
installed package to resolve a pending command that needs an unavailable service.

## Build from this workspace

- `pnpm nx run @zerospin/native:lib` compiles the JavaScript package and bundles
  [the bootstrap](src/host.js) into Swift's generated `Resources/host.bundle.js`.
- `pnpm nx run @zerospin/native:build` also bundles the tic-tac-toe entry into
  `dist/tic-tac-toe.js`.
- `pnpm nx run @zerospin/native:ts` checks TypeScript with the native build and
  workspace dependencies. Use a Swift build to verify Swift compilation.

### Generate Swift resources from a clean checkout

Use the Node, pnpm and Bun versions specified by the workspace. From the
repository root, run

```sh
bun --no-install packages/native/scripts/buildSwiftResources.mjs
swift build --package-path packages/swift
```

The [resource build](scripts/buildSwiftResources.mjs) installs esbuild and
`resolve.exports` in a temporary workspace using the checkout's lockfile.
It scans the host and Tic-Tac-Toe entries, then installs the external imports
at their original package locations with `pnpm install --frozen-lockfile`.
This preserves each package's versions, peer bindings and patches. Both builds
finish before the script copies `packages/swift/Sources/Zerospin/Resources/host.bundle.js`
and `packages/native/dist/tic-tac-toe.js` into the checkout. No workspace
installation or prebuilt libraries are needed.

Declare imports in the package that uses them and update `pnpm-lock.yaml`.
Workspace packages must match a pattern in `pnpm-workspace.yaml` and declare
their name and public subpaths in `package.json`. The [resolver](scripts/swiftResourceBuilds.mjs)
prefers an explicit `source` condition. For compiled exports and private imports,
set `rootDir` and `outDir` in `tsconfig.lib.json` or `tsconfig.json` so the
browser build can find the corresponding source file.
