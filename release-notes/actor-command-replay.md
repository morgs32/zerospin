Direct command callers now receive a flat `ICommandOutcome<S, F>`. Branch on `outcome._tag` and read `outcome.success` or `outcome.failure` alongside the original `outcome.finalizedAt`. A successful JSON `null` is a finalized result.

An authenticated command keeps its admitted identity and the original access
decision from `AggregateVersionRepo` or `ServiceVersionRepo`. A recorded denial stays denied. For
authorized input, each receiving release applies its own Actor guard,
selection, contract and eligible extension at the original logical time.
Reconstruction applies retained operations and preserves that release’s
recorded result. Replay produces neither provider calls nor duplicate original
submission outcomes.

Specify trusted calls in the owner release’s `contracts` and authenticated
calls in individual Actor grants. Withdrawing a grant closes fresh invocation
on adopting releases and keeps replay available. To end support, withdraw
remaining fresh grants and declare `endSupport` on an owner upgrade. Private
continuations register through their issuing operation and replay with the
frozen payload and original settlement.

`upgradeActor` uses separate synchronous historical identity, claims and
access adapters. A guard reaches an unavailable access field only when it
evaluates that field’s Effect. A valid historical command that needs an
unavailable fact advances with a release-local unsupported outcome.
Malformed evidence stops at the prior checkpoint.

SystemWorker preflight checks retained declarations, including Actor access
schemas, and fixed layouts before activating a release.
Native Systems check the System catalog for SQLite `user_version = 1`.
Both checks cover the new outcome representation even when the first Chain
has yet to open.

Standalone Aggregate storage requires version 24 for the new outcome format. Opening version 23 reports `node-storage-reset-required` and leaves the stored commands intact. There is no migration. Use empty affected storage and obtain separate approval for any reset.
