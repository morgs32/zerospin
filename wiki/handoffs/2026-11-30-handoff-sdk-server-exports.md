# Zerospin SDK browser and server exports

**Date** 2026-11-30  
**Focus** Write the canonical Linear spec for Zerospin’s public SDK import paths.

## Goal

A model or ordinary contract can be authored once and imported by a browser session and a Worker. A plain Vite browser build must fail when client code imports and uses an executable Actor release, including through an application re-export. Morgan explicitly confirmed the build failure and plugin-free behavior.

## Done

The [research note](../research/sdk-browser-server-exports.md) records comparable SDK designs, the existing Shopping session flow, and the browser and Worker resolution conditions. The existing Actor constructors import `@zerospin/server-only`. Its default entry throws during module evaluation. The agreed acceptance case requires the build command itself to fail. Named release exports serve CLI discovery.

## Open decision

The recommended spelling is `@zerospin/sdk` for shared authoring and `@zerospin/sdk/server` for backend authoring, retiring `@zerospin/sdk/browser`. A single literal root with environment-specific exports was also discussed. Morgan confirmed the behavior and requested a spec after hearing the two-path recommendation. Record the path choice as a proposal until confirmed. Morgan set aside the separate Agent and Actor SDK/tooling discussion.

## Remaining

1. Settle the import spelling. Sketch the same ordinary contract imported by a browser and a Worker, and a Worker importing an Actor release.
2. Specify the exact public exports and caller changes against the current barrels. The proposed server inventory covered System/configuration, owner releases, Actor identities and releases, backend Agent releases and command references, external contract implementations, and server-side contract extensions. It also proposed exposing existing `getSystemApi` and `SecretKey` from the SDK. Shared owner identities, external contract definitions, ordinary model and contract constructors, and serialized `ISystemSpec` belong at the shared root under this proposal. Check backend Agent placement against MOR-536.
3. Specify the positive browser build, the failing browser import through a barrel, and successful backend imports in the Node CLI and Worker compiler. Account for supported `@zerospin/core` import paths and the declarations seen by TypeScript. The export change concerns package resolution and authored imports. No persisted data change was identified.
4. Create or update one canonical MOR issue for this SDK work and return its link. PR #4 and MOR-536 supply context for separate changes.

## Suggested skills

1. `$to-spec` to produce the canonical Linear issue with acceptance scenarios and intended file changes.
2. `$grill-with-docs` if the import-path decision needs Morgan’s input.

## Pointers

1. [Current SDK root](../../packages/sdk/src/index.ts) · [browser entry](../../packages/sdk/src/browser/index.ts) · [export map](../../packages/sdk/package.json)
2. [Server-only export map](../../packages/server-only/package.json) · [default guard](../../packages/server-only/index.js)
3. [Worker compiler](../../packages/cli/src/deploy/compileWorker.ts) · [CLI config loader](../../packages/cli/src/deploy/loadZerospinConfigFn.ts)
4. [SDK reference](../../docs/content/reference/sdk.md) · [Shopping session](../../examples/shopping/src/zerospin/shopperSessionDefinition.ts)
5. [Originating review comment](https://github.com/morgs32/zerospin/pull/4#discussion_r4740609128) · [MOR-536](https://linear.app/morganatwork/issue/MOR-536/compile-active-backend-agentworkers-with-vite-and-initialize-their)
