# Browser and server exports for the Zerospin SDK

**Date** 2026-11-30

A browser session needs the model and ordinary contract values it executes locally. Shopping constructs its session with those values plus the Aggregate and Actor names and versions. The User Actor release lives in another module that supplies authentication and selections. The CLI discovers named owner release imports to build Workers. That check runs on the System's imports and says nothing about imports from an application's browser entry. [Shopping session](../../examples/shopping/src/zerospin/shopperSessionDefinition.ts) · [User Actor](../../examples/shopping/src/zerospin/aggregates/user/actors/userActorV1.ts) · [CLI discovery](../../packages/cli/src/deploy/loadReleaseSources.ts)

## Published patterns

- **Rocicorp Zero** exposes `defineMutator` at the package root. The same mutation can run optimistically in the browser and authoritatively on the server. Zero exposes server integrations through `@rocicorp/zero/server` and its adapter subpaths. This is the closest match to Zerospin's ordinary contracts. [Mutators](https://zero.rocicorp.dev/docs/mutators) · [Published export map source](https://github.com/rocicorp/mono/blob/main/packages/zero/package.json)
- **Firebase Firestore** gives callers one import path for a client API across environments. The package maps its root to different browser and Node implementations and supplies one public type declaration. Conditional exports also permit a package to expose different names by environment. For Zerospin, doing that would require matching declarations and resolver conditions for browser, Worker, and CLI consumers. [Firestore export map](https://github.com/firebase/firebase-js-sdk/blob/main/packages/firestore/package.json) · [Node conditional exports](https://nodejs.org/api/packages.html#conditional-exports)
- **TanStack Start** protects application modules as well as package imports. Its build can reject a client dependency on a marked server-only module or a `*.server.*` file and show the import chain. The framework's tooling gives the filename or marker its meaning. [Import protection](https://tanstack.com/start/latest/docs/framework/react/guide/import-protection)

## Proposed Zerospin import rule

Put shared declarations in `@zerospin/sdk`. A browser and a Worker that import a particular model or ordinary contract should use the same source file. Put executable Aggregate, Service, and Actor release constructors and external contract implementations in `@zerospin/sdk/server`. The existing browser SDK already distinguishes lightweight Aggregate definitions and external contract definitions from full release constructors. [Browser exports](../../packages/sdk/src/browser/index.ts) · [Backend exports](../../packages/sdk/src/index.ts)

Make the server subpath resolvable by the Worker build and the CLI, and unavailable to the browser build. Both an owner module and an Actor module then acquire an identifiable server dependency when they import their release constructor. For this to cover authored releases, supported application imports must go through those entry points. An application that reaches into a lower-level core subpath, or imports a server helper independently, needs separate enforcement if those paths are in scope. An extra named-export convention for Actors would only help if the build actually needed to discover Actors independently.

A single conditional root is also possible. It would need to omit server constructors when resolved for the browser, including in the declarations TypeScript selects.

## Agreed browser behavior

A plain Vite browser build must fail when application code imports and uses an Actor release, including through a re-export. The app needs no Zerospin plugin. The same app must be able to import a shared model or ordinary contract directly. The public import paths are still open.

Vite's default client conditions include `browser` and `module`. Zerospin's Worker compiler explicitly selects `workerd`, `worker`, and `module`. A proposed server subpath could provide runtime entries for `workerd` and Node, leaving browser resolution without a matching entry. Both builds select `module`, so using that condition for the server entry would also expose it to browsers. This is a proposed export map, pending a consumer build check. [Vite resolution conditions](https://vite.dev/config/shared-options.html#resolve-conditions) · [Worker build](../../packages/cli/src/deploy/compileWorker.ts) · [CLI config loader](../../packages/cli/src/deploy/loadZerospinConfigFn.ts)
