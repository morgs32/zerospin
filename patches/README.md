# Dependency patches

`sql.js@1.14.1.patch` allows the WASM initializer to run in Cloudflare Workers,
where `WorkerGlobalScope` exists but `self.location` does not. The validation
snapshot adapter supplies an already imported WASM module through
`instantiateWasm`; it does not fetch WASM relative to a script URL. The patch
only makes the unused script-location lookup optional.

With pnpm 11.1.1, install patch changes using
`pnpm install --config.optimisticRepeatInstall=false` to bypass its repeat-install
shortcut. The checked-in lockfile records the patch hash.

`vitest@5.0.5.patch` omits embedded Effect source text from the inline map
Vitest sends to `workerd/` projects. The Cloudflare pool transfers the code
and base64 map separately for each isolate. Vitest still has the original map
for stack traces. Consumers of the inline map alone need the source files to
show snippets.

Vitest 5.0.5 has no option to filter the map at serialization. On upgrade,
check for an upstream option first. Otherwise recheck the generated chunk,
the project name and resolved Effect paths, and compare Workerd stack frames,
case results and transfer sizes before renewing the patch.
