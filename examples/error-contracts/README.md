# Error contracts

This headless example exercises the public error codecs, typed diagnostics, and
scoped error preservation using the built `@zerospin/error` package. The browser
constructor case also loads a distinct source module to verify the duplicate
constructor diagnostic names both origins.

From the repository root:

```sh
pnpm nx run zerospin:test -- examples/error-contracts/tests
```
