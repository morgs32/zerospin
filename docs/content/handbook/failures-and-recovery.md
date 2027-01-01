---
title: Failures and recovery
description: Present business refusals, later synchronization failures, and uncertain outcomes without creating duplicate work.
order: 8
---

## A failure has a boundary

The UI must distinguish an invalid command from an unusable session or a command
whose completion is unknown. Expected refusals retain their result envelopes;
reported errors also update the existing session store. `failure` is the latest
reported `IZerospinError` or null. Lifecycle `status` decides whether the instance
remains usable. Managed React hooks own construction and generation replacement.
`SessionReady` throws the recorded terminal error to the nearest application error boundary.

| Report or result       | Meaning                                                                  | Application response                                     |
| ---------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------- |
| Staging `Failure`      | Local validation or evaluation refused the command                       | Explain the refusal and permit corrected input           |
| Admission refusal      | The command did not enter its authoritative command chain                | Show the recognized refusal; inspect capability/identity |
| Execution refusal      | An admitted command failed authoritative evaluation                      | Show the recognized refusal and read reconciled state    |
| Recovery-origin report | Connected recovery restored usability but local work may be unconfirmed  | Notify through the existing failure subscription         |
| Session-origin report  | Authentication or unrecovered startup/persistence/protocol defect failed | Show the application error boundary                      |
| Missing query row      | The query succeeded without a matching row                               | Present the ordinary empty state                         |

Recognized command and recovery reports preserve lifecycle status and readiness.
Their store occurrences preserve error fields, with fresh references even for
repeated messages. Command identity and retained command data remain the source for
command-specific handling; the latest error is not a retained command event.

The statuses are `idle` before initialization, `initializing` during acquisition,
`ready` with an initialized capability, `disposed` after explicit revocation and
`failed` after terminal reporting. Lazy Effect runtime acquisition stays idle.
Terminal reporting fences execution before atomically publishing `failed`, its
error and `initialized: null`. Cleanup, later reports and reconnects cannot
replace that first terminal error. Explicit disposal/reinitialization waits for
cleanup and preserves the latest nonterminal error; only a fresh instance starts
with null failure. `dispose()` resolves after asynchronous cleanup.

`useLiveQuery` returns `{ data, updatedAt }` with no `error` field. An uncaught typed query failure or authored exception reaches the nearest React error boundary as the original value. For a failed committed reread the query store retains the failure and the hook throws it on the next render. Sibling components retain their usable Session. Resetting the boundary retries the query.

For terminal Session failures, `SessionReady` throws the recorded `IZerospinError` during render. The nearest app error boundary can offer **Reload page** by calling `window.location.reload()`. Reload starts ordinary initialization and can encounter the same failure.
An application-authored 404 presentation changes neither the error's status nor
the document HTTP response.

Transport recovery remains active when the browser explicitly reports
`navigator.onLine === false`. An unexpected transport failure while apparently
online is terminal. Browsers can report online without Internet access, so some
Internet outages take this terminal path.

## Recognize connection failures

Connected authentication distinguishes `node-credentials-timeout`,
`node-local-preparation-timeout`, `node-backend-timeout`,
`node-backend-unreachable` and `node-authentication-unavailable`. Their typed
public diagnostics distinguish credential acquisition, local preparation,
backend invocation and the absence of an attached authentication provider.
Backend diagnostics identify a sanitized endpoint and RPC operation, plus the
timeout where applicable; they omit credentials and backend causes/stacks.

When the app chooses offline use, each session can reopen the saved user's
verified local identity for its exact request. `node-offline-identity-missing`
means that request has no eligible reference. Gate the view that needs it.
Pending commands can synchronize only after fresh online proof for the same
identity. Clearing offline access revokes every resume reference on the origin.

Renewed claims can keep the same verified identity. A changed identity
requires a separate Node. See
[the Node failure schemas](https://github.com/morgs32/zerospin/blob/main/packages/browser/src/Node/NodeErrors.ts)
and [browser retry ownership](/reference/browser#session-instance).

## Connected session recovery

Connected Aggregate and Service sessions recover retained-state failures and
unexpected connected startup or synchronization failures before publishing a
terminal session error. Recovery runs in production and development. Ordinary
authentication failures, network interruptions and command refusals keep their
existing handling; they do not authorize replacing local storage.

One recovery cycle is allowed per new session attempt. A fresh authenticated
snapshot must validate before destructive work. If that proof cannot be obtained,
storage is preserved. Recovery first attempts to preserve the complete retained
original-command stream, including its producer identity and command IDs. It
rebuilds resources from the snapshot and uses existing replay/admission to
reconcile those originals without creating new command identities.

For a recognized production storage format, if preserving repair cannot recover
the original-command stream, the SharedWorker may replace that namespace and initialize a
fresh producer. This fallback can lose local work. It never copies uncertain
commands into a new producer, and it changes neither backend data, login state
nor application drafts stored outside that namespace. Preservation is best effort;
there is no independent corruption-proof command journal.

Unknown command storage, missing producers and unsupported command dependencies
preserve the original data. An explicit local development clean uses a separate
namespace after the authenticated snapshot proves which System history it replaced.
[Connected storage upgrades](/reference/browser#connected-browser-storage-upgrades)

Attached tabs withdraw readiness while recovery runs. Replacement requires live
reset acknowledgements, and a still-attached tab that does not acknowledge within
15 seconds prevents it. Retired deliveries cannot install into a repaired
session, even when the repaired producer keeps the same identity. Replay finishes
before replacement projections become usable.

Successful preservation is silent. When local changes may have been lost or left
unconfirmed, the framework reports a nonterminal `origin: 'recovery'` occurrence
through the existing failure store after restoring usability. Subscribe before
the loading gate so an existing toast handler can receive a startup notice. Every
recovery attempt is recorded in diagnostics; no new recovery UI is required.

The cycle attempts preservation and at most one fresh-producer fallback. Failed
recovery publishes the terminal error that `SessionReady` throws. Reloading the page starts a new attempt. Ordinary reconnects and successful recovery do not replenish
the allowance. Concurrent attachments join a recovery already in progress.

Framework error codes retain their stable identity and gain explanatory default
messages. Explicit context and application-authored business errors retain their
own wording. Checkpoint errors include public position/hash observations;
public RPC errors exclude backend causes and stacks.

## Handle the result envelope

Staging returns an `IResult` with either `_tag: 'Success'` and `success`, or `_tag: 'Failure'` and `failure`:

```ts
import { stageAggregateSessionCommand } from '@zerospin/sdk';
import { useSession } from '@zerospin/react';
import { gameSessionDefinition } from './gameSessionDefinition';

export function useCreateGame() {
  const session = useSession(gameSessionDefinition);
  return (id: `gam_${string}`) => {
    const staged = stageAggregateSessionCommand({
      session,
      contractName: 'createGame',
      payload: { id },
    });
    if (staged._tag === 'Failure') {
      return { ok: false as const, message: staged.failure.message };
    }
    return {
      ok: true as const,
      sessionId: staged.success.sessionId,
      sessionIndex: staged.success.sessionIndex,
    };
  };
}
```

This success means local aggregate staging, as explained in [synchronization](/handbook/sessions-and-synchronization). Unexpected defects can throw even from synchronous aggregate staging or validation, separately from their declared `Failure` results, and also terminate the session through its store reporter. Service staging is also synchronous. Its later transport/admission work belongs to the session lifetime; the owner independently replaces terminally failed session content.

## Declare and recognize business errors

Use `ContractError.schema`, `ActorError.schema`, or `AggregateError.schema` with a concrete code and any structured extra data the user needs. Declare each failure at the contract/policy use site. Guards receive those declared constructors as `failures` and fail by yielding or returning the constructed error.

The public wire failure is JSON. Recognition with the exact contract's codecs supplies a typed error when known while preserving the transported failure. `resolveFailure(contract, publicFailure)` and `resolveSessionFailure(release, commandName, publicFailure)` are Effects for that recognition boundary. Do not assume a decoded class instance is already present in an arbitrary stored or received JSON value.

Selected command delivery carries `failure: PublicFailure | null`.
A private refusal is scoped to the exact Actor name and version, full verified
identity, Session, Node and submission. Other recipients and successful occurrences receive
`failure: null`. A peer recovering the [exact original](/handbook/selected-views#from-selected-history-to-a-session)
can install its resolution without reporting the failure to the user. Reopening
a Native replica also reconciles saved submissions without a new notification.

Confirmed command IDs settle matching pending optimism even when no rows
changed. A nonnull `aggregateIndex` or `serviceIndex` distinguishes a confirmed
command from a pending row whose failure is also null.

[Scheduled commands](/handbook/command-lifecycle#admit-a-scheduled-command) have
no optimistic result or execution callback. The owner records a failed
`outcome` for a declared refusal even when the projected row stays unchanged.

For a [finalized command](/handbook/command-lifecycle#follow-a-result-or-a-recorded-command),
inspect `outcome._tag`. Read `outcome.failure` for a refusal or `outcome.success`
for the encoded result. Both include `outcome.finalizedAt`. The local command's
`stagingOutcome: { result, completedAt }` retains its original preview result
and time across ordinary Node view installation.

[Private command history](/handbook/sessions-and-synchronization#read-private-command-history)
adds `phase: 'execution'` to the original outcome. To decode a successful
result, pass `outcome.success` as `result` to `resolveContractResult` with
the exact contract, `commandName` and `contractVersion`. A mismatch reports
a protocol or identity error.

## Observe new errors within the session owner

```tsx
useEffect(
  () =>
    session.store.subscribe((state, previous) => {
      if (
        state.status !== 'failed' &&
        state.failure !== null &&
        state.failure !== previous.failure
      ) {
        toast.error(state.failure.message);
      }
    }),
  [session],
);
```

Mount the observer for the whole session-owner lifetime, including initialization
and recovery; gate only readers and command UI on readiness. The effect owns
unsubscribe. It does not replay the current failure when mounted; terminal
presentation belongs to the nearest app error boundary. One throwing store observer is
logged without blocking other observers or terminal disposal. Choose either the
form's direct result handling or this subscription for staging-refusal messages
to avoid duplication; retain presentation for later admission/execution refusals.

`session.reportFailure({ origin: 'command', error })` accepts a recognized
command refusal. The framework uses `{ origin: 'recovery', error }` for a
nonterminal possible-loss notice. `{ origin: 'session', error }` accepts an unknown
terminal failure. Runtime defect reporting distinguishes Effect Fail from Die before
normalization and preserves the execution's original Exit/Cause. A merely
returned typed application failure is not automatically reported. Errors outside
that runtime, including application asynchronous callbacks, need explicit
reporting. Reporting does not change command outcomes.

## Retry the intended action safely

After a lost reply, let the Session repeat handoff at its original Session coordinates and let the connected Node retry the same private push position. Inspect the originating Session’s resolution, any private failure and authoritative domain state before submitting another irreversible operation. Staging again creates a new submission. Reexecuting a direct System call admits a fresh command.

A Session guard refusal before recording work creates no continuation.
For a recorded command, a lost reply leaves the source Chain's operation
pending. Only a proven refusal of that exact operation can produce
`AdmissionRefused`. An admitted command's execution failure carries
`finalizedAt`. See [recorded delivery](/handbook/command-lifecycle#follow-a-result-or-a-recorded-command).

A contract Effect exposes only its successful returned `{ operations, result }` batch. Failed attempts contribute no operations; retry or recovery returns a new complete batch. A later server failure prevents checked child operations from being applied. Result encoding also finishes before operation application. Keep irreversible provider calls in [external contracts](/handbook/external-work), where responses and continuation progress have explicit durable boundaries.

For local storage/schema incompatibility during pre-release development, use the documented empty-storage/reset path rather than writing a fallback decoder. See [development and deployment](/guides/develop-and-deploy).

## Trace a failed RPC

`getApi` opens a batch when the method Effect runs. Selection can fail before
invocation. A network failure after invocation leaves the remote outcome
unknown. An invalid response envelope also gives no trustworthy outcome.
Inspect the [command's durable progress](/handbook/command-lifecycle)
before deciding whether another submission is appropriate. The HTTP
capability does not automatically retry the call.

`reportRpcTelemetry` links the local method span to valid caller context and
exports only records produced by this invocation. Imported spans remain
available for inspection without being exported twice. An exporter failure
leaves the original result intact. An existing backend trace stays attached
to the failure so a forwarding call cannot hide its source. A successful
export response alone cannot prove the provider indexed the trace.

For a storage investigation, `SystemApi.getRepoRegistrations` identifies
registered Repos of a given type. `getRepoTableRows` checks the requested
name against that registration before asking the owner for its table.
These administrative reads are separate from an Actor's selected data.
