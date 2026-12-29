Direct command callers now receive a flat `ICommandOutcome<S, F>`. Branch on `outcome._tag` and read `outcome.success` or `outcome.failure` alongside the original `outcome.finalizedAt`. A successful JSON `null` is a finalized result.

SystemWorker preflight checks the fixed layout before activating a release.
Native Systems check the System catalog for SQLite `user_version = 1`.
Both checks cover the new outcome representation even when the first Chain
has yet to open.

Standalone Aggregate storage requires version 24 for the new outcome format. Opening version 23 reports `node-storage-reset-required` and leaves the stored commands intact. There is no migration. Use empty affected storage and obtain separate approval for any reset.
