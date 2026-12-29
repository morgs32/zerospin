# Admission, visibility and provisioning

Read this when a user needs private field/row exposure, shared-service ownership
checks, or admission-time aggregate provisioning.

## Identity and visibility

For a tenant-scoped Service, verify the credential’s subject and return `{ identity, claims }`. Check current membership in `authorize`. Bind selections to verified string identity fields. Use a row predicate tied to the user or their membership in the selected models, and validate related-row
predicates as well. An unfiltered `db.findMany(model)` selects every row of that model.

Read privacy has two independent parts. `selections` choose rows from the
canonical query database. The Actor’s `exposedModels` chooses exposed fields. To hide a secret
attribute, construct a limited model with `makeLimitedModel`, retaining
the canonical name, abbreviation, version, framework fields and exact visible
descriptors/codecs. Keep public reference relationships within the exposed model
graph. Do not use selection `columns` to hide fields: actor selections require
complete canonical rows. Public contracts declare explicit read fields and the
Actor must expose each of those fields; it can hide unrelated fields from a
read-only dependency. A model mutated by the command still requires complete
canonical exposure. Session models use the chosen exposed declarations.

For writes in a shared service, compare the selected resource's canonical owner
with the verified identity inside `actor.guards[commandName]`. A filtered cart
projection alone does not stop a caller from submitting another cart's ID.
Declare the actor-scoped refusal on the public contract and return it through
the guard's `failures` constructors. Aggregate Actors use the same guard map
and receive `aggregateId`. Ordinary contract guards enforce shared business
rules on selected rows.

## Provision on fresh Session open

Keep `authorize` read-only. It receives verified `identity` and `claims`, the
Actor's canonical `db`, pinned `aggregateApis` and, for an Aggregate, `aggregateId`.
Declare private facts with `accessSchema` on the Actor. Only validated fields
reach guards or the recorded decision. A fresh original
rechecks permission outside the write transaction. An interrupted attempt
must recheck. Recovery after commit uses the saved evaluation.

In `session.initialize` use `executeCommand({ commandName, contractVersion, payload })`
with an exact `actors.system.contracts` grant. Check `outcome._tag` and handle
`outcome.failure` before completing open. Enforce uniqueness inside the creation
command so concurrent opens can safely provision the same row. Renewal and direct
commands skip initialization.

See the Handbook on [Actors and authorization](https://github.com/morgs32/zerospin/blob/main/docs/content/handbook/actors-and-authorization.md).
