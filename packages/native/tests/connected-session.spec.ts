import { it } from '@effect/vitest';
import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import * as transport from '@zerospin/browser/AggregateNode/receiveCommandRows';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateNodeDelivery } from '@zerospin/core/Node/types';
import { expect, vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { makeNativeSession } from '../src/makeNativeSession.ts';

import {
  configuration,
  inputs,
  nativeFiles,
  openSession,
} from './connectedNative.ts';

const installed = {
  initialized: true,
  resources: { game: [{ board: '.........' }] },
  node: { uncertainHandoffs: 0, nodeIndex: 1, pushIndex: 1 },
};

async function connectedSession(holdRejection?: () => Promise<void>) {
  const { freshView, snapshot, getSnapshot } = await nativeFiles();
  // Keep the socket offline. A forced push will settle with node-offline only
  // after the real subscription is allowed to install its allocation.
  vi.stubGlobal('navigator', { onLine: false });
  const allocationHeld = Promise.withResolvers<IAggregateNodeDelivery>();
  const releaseAllocation = Promise.withResolvers<void>();
  const deliveryFinished = Promise.withResolvers<void>();
  const snapshots: IAggregateNodeDelivery[] = [];
  const subscribe = AggregateNode.prototype.subscribe;
  vi.spyOn(AggregateNode.prototype, 'subscribe').mockImplementation(
    function (this: AggregateNode, subscriber, signal) {
      return subscribe.call(
        this,
        {
          ...subscriber,
          async view(delivery) {
            if (delivery._tag === 'Snapshot') snapshots.push(delivery);
            if (delivery.state.admissionRejection) await holdRejection?.();
            if (delivery._tag !== 'Delta' || !delivery.commandCoverage.length) {
              return subscriber.view(delivery);
            }
            allocationHeld.resolve(delivery);
            await releaseAllocation.promise;
            return subscriber.view(delivery).finally(deliveryFinished.resolve);
          },
        },
        signal,
      );
    },
  );
  const push = vi.spyOn(AggregateNodeSynchronization.prototype, 'push');
  const accept = vi.spyOn(AggregateNode.prototype, 'accept');
  const changed = vi.fn();
  const session = await makeNativeSession({
    sessionDefinition: gameSessionDefinition,
    configuration,
    changed,
  });
  return {
    session,
    freshView,
    allocationHeld: allocationHeld.promise,
    async deliver() {
      releaseAllocation.resolve();
      await deliveryFinished.promise;
    },
    getSnapshot,
    push,
    accept,
    changed,
    snapshot,
    snapshots,
  };
}

/*
 * 1. Let the original reach AggregateNode and hold its allocation.
 * 2. Install the allocation and observe the first forced push.
 */
it('forces a push only after the replica installs the allocation and its checkpoint together', async () => {
  const { session, allocationHeld, deliver, push, accept, changed } =
    await connectedSession();
  try {
    // 1 — Observe the transport returning without installing the delivery.
    const receive = vi.spyOn(transport, 'receiveCommandRows');
    expect(session.stage('createGame', { id: 'gam_one' })).toMatchObject({
      _tag: 'Success',
    });
    const pushing = session.pushNow();
    await allocationHeld;
    expect(accept).toHaveBeenCalledOnce();
    await receive.mock.results[0]!.value;
    expect(push).not.toHaveBeenCalledWith(true);
    expect(session.snapshot()).toMatchObject({
      node: { uncertainHandoffs: 1, nodeIndex: 0 },
    });
    // 2 — No publication can combine the new allocation with the old checkpoint.
    const published: unknown[] = [];
    changed.mockImplementation(() => published.push(session.snapshot()));
    await deliver();
    await expect(pushing).rejects.toMatchObject({ code: 'node-offline' });
    expect(push).toHaveBeenCalledWith(true);
    expect(published).not.toHaveLength(0);
    for (const view of published) {
      expect(view).toMatchObject(installed);
    }
  } finally {
    await session.dispose();
  }
});

/*
 * 1. Retain one original and suspend before installation.
 * 2. Release the old callback and try a different identity.
 * 3. Reconcile the original on the same identity.
 */
it.each(['suspend', 'clearAuthentication'] as const)(
  'fences outstanding work on %s and checks identity before reconciling on resume',
  async stop => {
    const {
      session,
      allocationHeld,
      deliver,
      push,
      accept,
      changed,
      snapshot,
      snapshots,
    } = await connectedSession();
    try {
      // 1 — Stop while pushNow is waiting for this original.
      const staged = session.stage('createGame', { id: 'gam_one' });
      const waiting = expect(session.pushNow()).rejects.toMatchObject({
        code: 'outbox-source-replaced',
      });
      const { commandCoverage } = await allocationHeld;
      expect(commandCoverage).toMatchObject([
        { sessionIndex: 1, nodeIndex: 1, pushIndex: 1 },
      ]);
      expect(staged).toMatchObject({
        success: { sessionId: commandCoverage[0]!.sessionId, sessionIndex: 1 },
      });
      await session[stop]();
      await waiting;

      // 2 — Neither the stale allocation nor a different identity can restore readiness.
      changed.mockClear();
      await deliver();
      expect(changed).not.toHaveBeenCalled();
      expect(session.snapshot()).toMatchObject({
        initialized: false,
        node: { uncertainHandoffs: 1, nodeIndex: 0 },
      });
      expect(push).not.toHaveBeenCalledWith(true);
      if (stop === 'clearAuthentication') {
        expect(session.snapshot()).toMatchObject({
          node: { authentication: 'signed-out', blockedWork: true },
        });
      }

      snapshot.claims = { ...inputs.claims, userId: 'user_other' };
      await expect(session.resume()).rejects.toMatchObject({
        code: 'node-authentication-rejected',
      });
      expect(snapshots).toHaveLength(1);
      expect(session.snapshot()).toMatchObject({ initialized: false });

      // 3 — The initial snapshot supplies the unchanged coordinates.
      snapshot.claims = inputs.claims;
      await session.resume();
      expect(snapshots.at(-1)?.commandCoverage).toEqual(commandCoverage);
      expect(session.snapshot()).toMatchObject(installed);
      expect(accept).toHaveBeenCalledOnce();
    } finally {
      await session.dispose();
    }
  },
);

/*
 * 1. Hold the credential check for an in-progress resume.
 * 2. Suspend again and release the successful response.
 */
it('cancels a resume still verifying the identity when suspension wins', async () => {
  const { session, snapshot, snapshots, changed, getSnapshot } =
    await connectedSession();
  const verifying = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    // 1 — Block the fresh authentication round.
    await session.suspend();
    changed.mockClear();
    getSnapshot.mockImplementationOnce(async () => {
      verifying.resolve();
      await release.promise;
      return { link: null, result: { _tag: 'Success', success: snapshot } };
    });
    const resuming = expect(session.resume()).rejects.toMatchObject({
      code: 'node-authentication-cancelled',
    });
    await verifying.promise;

    // 2 — The retired round must not subscribe again.
    await session.suspend();
    release.resolve();
    await resuming;
    expect(changed).not.toHaveBeenCalled();
    expect(snapshots).toHaveLength(1);
    expect(session.snapshot()).toMatchObject({ initialized: false });
  } finally {
    await session.dispose();
  }
});

/*
 * 1. Start a retention wait.
 * 2. Suspend after installation but before pushNow continues.
 */
it('cannot force a push if suspension wins between installation and the waiting continuation', async () => {
  const { session, allocationHeld, deliver, push, changed } =
    await connectedSession();
  try {
    // 1 — Keep the waiter pending until we can schedule suspension.
    session.stage('createGame', { id: 'gam_one' });
    const waiting = expect(session.pushNow()).rejects.toMatchObject({
      code: 'node-tab-detached',
    });
    await allocationHeld;

    // 2 — The synchronous publication precedes the waiter’s continuation.
    const suspended = Promise.withResolvers<void>();
    changed.mockImplementationOnce(() => {
      queueMicrotask(() => suspended.resolve(session.suspend()));
    });
    await deliver();
    await suspended.promise;
    await waiting;
    expect(push).not.toHaveBeenCalledWith(true);
  } finally {
    await session.dispose();
  }
});

/*
 * 1. Dispose with a retained original and a pending wait.
 * 2. Reopen both files with a fresh Node view, then release the old delivery.
 */
it('reconciles after disposal between Node retention and installation without a later append', async () => {
  // 1 — Disposal cancels the waiter without losing the original.
  const native = await connectedSession();
  native.session.stage('createGame', { id: 'gam_one' });
  const waiting = expect(native.session.pushNow()).rejects.toMatchObject({
    code: 'outbox-source-replaced',
  });
  const { commandCoverage } = await native.allocationHeld;
  native.changed.mockClear();
  await native.session.dispose();
  await waiting;

  // 2 — Only the replacement subscription may publish.
  await native.freshView();
  const reopened = await makeNativeSession({
    sessionDefinition: gameSessionDefinition,
    configuration,
    changed: vi.fn(),
  });
  try {
    await native.deliver();
    expect(native.changed).not.toHaveBeenCalled();
    expect(native.snapshots.at(-1)?.commandCoverage).toEqual(commandCoverage);
    expect(reopened.snapshot()).toMatchObject(installed);
    expect(native.accept).toHaveBeenCalledOnce();
  } finally {
    await reopened.dispose();
  }
});

/*
 * 1. Hold the allocation while automatic synchronization rechecks credentials.
 * 2. Reject the identity before releasing that older delivery.
 */
it.each([
  'node-authentication-rejected',
  'session-access-revoked',
  'session-claims-mismatch',
])(
  'retires the session on %s even when allocation delivery is held',
  async code => {
    const { session, allocationHeld, deliver, push, snapshot, changed } =
      await connectedSession();
    try {
      // 1 — Automatic push reconnects before the replica can install coverage.
      if (code === 'node-authentication-rejected') {
        snapshot.claims = { ...inputs.claims, userId: 'user_other' };
      } else {
        openSession.mockReturnValueOnce({
          getSnapshot: async () => ({
            link: null,
            result: {
              _tag: 'Failure',
              failure: {
                _tag: 'ZerospinError',
                code,
                message: code,
                status: 403,
                extra: null,
              },
            },
          }),
        });
      }
      vi.stubGlobal('navigator', { onLine: true });
      session.stage('createGame', { id: 'gam_one' });
      const waiting = expect(session.pushNow()).rejects.toMatchObject({
        code: 'outbox-source-replaced',
      });
      await allocationHeld;

      // 2 — The outstanding wait must end without installing the allocation.
      await waiting;
      expect(session.snapshot()).toMatchObject({
        initialized: false,
        node: null,
        failure: expect.stringContaining(code),
      });
      changed.mockClear();
      await deliver();
      expect(changed).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalledWith(true);
    } finally {
      await session.dispose();
    }
  },
);

/*
 * 1. Hold the allocation as synchronization reports a command admission rejection.
 * 2. Stage another command after the allocation installs but before the rejection.
 * 3. Publish the failure and settle the blocked push without losing the new edit.
 */
it('installs the allocation before its admission rejection and cancels later retention waits', async () => {
  const rejectionHeld = Promise.withResolvers<void>();
  const releaseRejection = Promise.withResolvers<void>();
  const { session, allocationHeld, deliver, push, changed, accept } =
    await connectedSession(() => {
      rejectionHeld.resolve();
      return releaseRejection.promise;
    });
  try {
    // 1 — The synchronization driver reports both the rejection and the blocked connection.
    session.stage('createGame', { id: 'gam_one' });
    const { commandCoverage } = await allocationHeld;
    const synchronization = push.mock.contexts[0];
    if (!(synchronization instanceof AggregateNodeSynchronization)) {
      throw new Error('Expected automatic synchronization');
    }
    const { sessionId, sessionIndex, commandName } = commandCoverage[0]!;
    changed.mockClear();
    synchronization.node.admissionRejected({
      sessionId,
      sessionIndex,
      commandName,
      failure: {
        _tag: 'ZerospinError',
        code: 'invalid-move',
        message: 'Move rejected',
        status: null,
        extra: null,
      },
    });
    synchronization.node.connectionState(
      'blocked',
      new Error('Admission rejected'),
    );
    expect(changed).not.toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({
      node: { admissionRejection: null, nodeIndex: 0, uncertainHandoffs: 1 },
      failure: null,
    });

    // 2 — AggregateNode is blocked while the Session can still stage an edit.
    await deliver();
    await rejectionHeld.promise;
    expect(session.snapshot()).toMatchObject(installed);
    const blocked = Promise.withResolvers<void>();
    const node = accept.mock.contexts[0];
    if (!(node instanceof AggregateNode)) {
      throw new Error('Expected the AggregateNode retaining the create');
    }
    const status = node.status.bind(node);
    vi.spyOn(node, 'status').mockImplementation(() => {
      const state = status();
      if (state.blockedWork) blocked.resolve();
      return state;
    });
    expect(
      session.stage('playX', { id: 'gam_one', board: '.........', square: 0 }),
    ).toMatchObject({ _tag: 'Success' });
    const waiting = expect(session.pushNow()).rejects.toMatchObject({
      code: 'outbox-source-inactive',
    });
    await blocked.promise;
    expect(accept).toHaveBeenCalledOnce();

    // 3 — Only the create has an allocation. The move remains in the replica.
    const published: unknown[] = [];
    changed.mockImplementation(() => published.push(session.snapshot()));
    releaseRejection.resolve();
    await waiting;
    expect(published.at(-1)).toMatchObject({
      initialized: true,
      resources: { game: [{ board: 'X........' }] },
      node: { ...installed.node, uncertainHandoffs: 1 },
      failure: 'Move rejected',
    });
    expect(push).not.toHaveBeenCalledWith(true);
  } finally {
    releaseRejection.resolve();
    await session.dispose();
  }
});
