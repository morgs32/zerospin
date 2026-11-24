# Usage of `@zerospin/machine`

On November 24, 2026, no other Zerospin workspace project declared or imported this package. Searching source for the package name, direct paths into its implementation, and `makeMachine` found no runtime caller outside the package. The pnpm lockfile lists only the package’s own importer. [Workspace snapshot](https://github.com/morgs32/zerospin/tree/a70b5a4f255d2b55f71216ec84c277e4eb2c0368) · [Lockfile](https://github.com/morgs32/zerospin/blob/a70b5a4f255d2b55f71216ec84c277e4eb2c0368/pnpm-lock.yaml#L1058)

Release tooling still references it. Nx includes it in the fixed release group, and the standalone publish script runs its `lib` build and calls `releasePublish` against the local registry. The root README advertises installing it and importing its subpaths. [Nx configuration](https://github.com/morgs32/zerospin/blob/a70b5a4f255d2b55f71216ec84c277e4eb2c0368/nx.json#L88) · [Publish script](https://github.com/morgs32/zerospin/blob/a70b5a4f255d2b55f71216ec84c277e4eb2c0368/scripts/publish-machine.mjs#L10-L20) · [Installation instructions](https://github.com/morgs32/zerospin/blob/a70b5a4f255d2b55f71216ec84c277e4eb2c0368/README.md#L264-L270)

A literal search for `@zerospin/machine` in the local zerospinner, plural.fm, qrk.sh and mentormailbox checkouts found no references outside Markdown, including in lockfiles. Usage by other registry consumers is unknown.

Removing the package from this workspace would involve deleting its source and dedicated publish script, removing the Nx release entry and installation instructions, and refreshing the lockfile. No application call site or storage change was identified.
