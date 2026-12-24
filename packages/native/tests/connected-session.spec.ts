import { it } from '@effect/vitest';
import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import * as transport from '@zerospin/browser/AggregateNode/receiveCommandRows';
import { describe, expect, onTestFinished, vi } from 'vitest';

import { makeNativeSession } from '../src/makeNativeSession.ts';

import { connectedSession, game, inputs } from './connectedNative.ts';

const installed = {
  initialized: true,
  resources: { game: [{ board: '.........' }] },
  node: { uncertainHandoffs: 0, nodeIndex: 1, pushIndex: 1 },
};
const pending = { uncertainHandoffs: 1, nodeIndex: 0, pushIndex: 0 };
const move = { id: 'gam_one', board: '.........', square: 0 };
const replaced = { code: 'outbox-source-replaced' };
const otherUser = { ...inputs.claims, userId: 'user_other' };
const publicError = {
  _tag: 'ZerospinError',
  status: null,
  extra: null,
} as const;

describe('connected Native Session', () => {
  // 1. Finish transport. 2. Install the held delivery.
  it('forces a push only after installing the allocation and checkpoint together', async () => {
    const { session, allocation, deliver, push, accept, changed } =
      await connectedSession();
    // 1. Node retention alone cannot unblock pushNow.
    const receive = vi.spyOn(transport, 'receiveCommandRows');
    expect(session.stage('createGame', { id: 'gam_one' })).toMatchObject({
      _tag: 'Success',
    });
    const pushing = session.pushNow();
    await allocation;
    expect(accept).toHaveBeenCalledOnce();
    await receive.mock.results[0]!.value;
    expect(push).not.toHaveBeenCalledWith(true);
    expect(session.snapshot()).toMatchObject({ node: pending });

    // 2. Every publication must include both coordinates.
    changed.mockClear();
    await deliver();
    await expect(pushing).rejects.toMatchObject({ code: 'node-offline' });
    expect(push).toHaveBeenCalledWith(true);
    expect(changed).toHaveBeenCalled();
    for (const { value } of changed.mock.results) {
      expect(value).toMatchObject(installed);
    }
  });

  // 1. Stop mid-handoff. 2. Try a different user. 3. Restore the original.
  it.each([
    { stop: 'suspend', node: pending },
    {
      stop: 'clearAuthentication',
      node: { ...pending, authentication: 'signed-out', blockedWork: true },
    },
  ] as const)(
    'fences pending work on $stop until the same identity resumes',
    async ({ stop, node }) => {
      const native = await connectedSession();
      const { session, changed, snapshot, snapshots } = native;
      // 1. Stop after allocation but before the replica sees it.
      const staged = session.stage('createGame', { id: 'gam_one' });
      const waiting = expect(session.pushNow()).rejects.toMatchObject(replaced);
      const { commandCoverage } = await native.allocation;
      expect(commandCoverage).toMatchObject([
        { sessionIndex: 1, nodeIndex: 1, pushIndex: 1 },
      ]);
      expect(staged).toMatchObject({
        success: { sessionId: commandCoverage[0]!.sessionId, sessionIndex: 1 },
      });

      await session[stop]();
      await waiting;
      changed.mockClear();
      const stopped = session.snapshot();
      expect(stopped).toMatchObject({ initialized: false, node });
      await native.deliver();
      const unavailable = { code: 'native-session-unavailable' };
      await expect(session.pushNow()).rejects.toMatchObject(unavailable);
      expect(() => session.stage('playX', move)).toThrow(
        expect.objectContaining(unavailable),
      );
      expect(session.snapshot()).toEqual(stopped);

      // 2. Denial must leave the stopped replica untouched.
      snapshot.claims = otherUser;
      await expect(session.resume()).rejects.toMatchObject({
        code: 'node-authentication-rejected',
      });
      expect(snapshots).toHaveLength(1);
      expect(session.snapshot()).toEqual(stopped);
      expect(changed).not.toHaveBeenCalled();
      expect(native.push).not.toHaveBeenCalledWith(true);

      // 3. Recover the same coordinates without another append.
      snapshot.claims = inputs.claims;
      await session.resume();
      expect(snapshots.at(-1)?.commandCoverage).toEqual(commandCoverage);
      expect(session.snapshot()).toMatchObject(installed);
      expect(native.accept).toHaveBeenCalledOnce();
    },
  );

  // 1. Pause authentication. 2. Suspend before the reply.
  it('cancels a resume still verifying identity when suspension wins', async () => {
    const { session, snapshot, snapshots, changed, getSnapshot, push } =
      await connectedSession();
    const verifying = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await session.suspend();
    changed.mockClear();
    // 1. Hold the successful response.
    getSnapshot.mockImplementationOnce(async () => {
      verifying.resolve();
      await release.promise;
      return { link: null, result: { _tag: 'Success', success: snapshot } };
    });
    const resuming = expect(session.resume()).rejects.toMatchObject({
      code: 'node-authentication-cancelled',
    });
    // 2. The cancelled check cannot subscribe again.
    await verifying.promise;
    await session.suspend();
    release.resolve();
    await resuming;
    expect(changed).not.toHaveBeenCalled();
    expect(snapshots).toHaveLength(1);
    expect(session.snapshot()).toMatchObject({ initialized: false });
    expect(push).not.toHaveBeenCalledWith(true);
  });

  // 1. Hold the allocation. 2. Suspend from the publication before pushNow resumes.
  it('cannot force a push if suspended between installation and the waiting continuation', async () => {
    const { session, allocation, deliver, push, changed } =
      await connectedSession();
    // 1 — Ensure pushNow is waiting before allowing installation.
    session.stage('createGame', { id: 'gam_one' });
    const waiting = expect(session.pushNow()).rejects.toMatchObject({
      code: 'node-tab-detached',
    });
    await allocation;
    // 2 — Publication runs synchronously before the waiter continues.
    const suspended = Promise.withResolvers<void>();
    changed.mockImplementationOnce(() => {
      queueMicrotask(() => suspended.resolve(session.suspend()));
    });
    await deliver();
    await suspended.promise;
    await waiting;
    expect(session.snapshot()).toMatchObject({
      ...installed,
      initialized: false,
    });
    expect(push).not.toHaveBeenCalledWith(true);
  });

  // 1. Dispose with a pending wait. 2. Reopen before the old callback runs.
  it('reconciles after disposal between retention and installation without another append', async () => {
    const native = await connectedSession();
    const { session, changed } = native;
    session.stage('createGame', { id: 'gam_one' });
    const waiting = expect(session.pushNow()).rejects.toMatchObject(replaced);
    const { commandCoverage } = await native.allocation;
    changed.mockClear();
    // 1. The waiter belongs to the first attachment.
    await session.dispose();
    await waiting;
    await expect(session.resume()).rejects.toMatchObject({
      code: 'native-session-disposed',
    });

    // 2. Only the new attachment can publish.
    await native.freshView();
    const reopened = await makeNativeSession({ ...game, changed: vi.fn() });
    onTestFinished(reopened.dispose);
    await native.deliver();
    expect(changed).not.toHaveBeenCalled();
    expect(native.snapshots.at(-1)?.commandCoverage).toEqual(commandCoverage);
    expect(reopened.snapshot()).toMatchObject(installed);
    expect(native.accept).toHaveBeenCalledOnce();
    expect(native.push).not.toHaveBeenCalledWith(true);
  });

  // 1. Commit a conflict before installation. 2. Reopen the same replica.
  it('reconciles a model conflict without reporting it to a new Session', async () => {
    const native = await connectedSession();
    const { session } = native;
    session.stage('createGame', { id: 'gam_one' });
    const { producer, commandCoverage } = await native.allocation;
    const { sessionId, sessionIndex, commandName } = commandCoverage[0]!;
    const failure = {
      ...publicError,
      code: 'operation-unique-conflict',
      message: 'Game already exists',
    };
    // 1. The held allocation keeps the final out of the originating Session.
    await producer.receiveCommand({
      id: 'cmd_conflict',
      commandName,
      pushIndex: 1,
      aggregateIndex: 1,
      dispositionChainHash: '1'.repeat(64),
      delta: { upserted: [], deleted: [] },
      failure,
    });
    await session.dispose();
    await native.deliver();

    // 2. The saved submission identity still matches the private resolution.
    await native.freshView();
    const reopened = await makeNativeSession({ ...game, changed: vi.fn() });
    onTestFinished(reopened.dispose);
    expect(native.snapshots.at(-1)?.commandCoverage).toMatchObject([
      { sessionId, sessionIndex, resolution: { failure } },
    ]);
    expect(reopened.snapshot()).toMatchObject({
      initialized: true,
      resources: { game: [] },
      node: { outcomeIndex: 1, uncertainHandoffs: 0 },
      failure: null,
    });
    expect(native.accept).toHaveBeenCalledOnce();
  });

  // 1. Deny automatic synchronization. 2. Deliver the stale allocation.
  it.each([
    ['node-authentication-rejected', otherUser],
    ['session-access-revoked', null],
    ['session-claims-mismatch', null],
  ] as const)(
    'retires on %s before the pending allocation arrives',
    async (code, claims) => {
      const native = await connectedSession();
      const { session, snapshot, changed } = native;
      const result = claims
        ? { _tag: 'Success', success: { ...snapshot, claims } }
        : {
            _tag: 'Failure',
            failure: { ...publicError, code, message: code, status: 403 },
          };
      // 1. Credential verification races the held delivery.
      native.openSession.mockReturnValueOnce({
        getSnapshot: async () => ({ link: null, result }),
      });
      vi.stubGlobal('navigator', { onLine: true });
      session.stage('createGame', { id: 'gam_one' });
      const waiting = expect(session.pushNow()).rejects.toMatchObject(replaced);
      await native.allocation;
      await waiting;
      await expect(session.pushNow()).rejects.toMatchObject({ code });
      const retired = session.snapshot();
      expect(retired).toEqual({
        initialized: false,
        resources: {},
        node: null,
        failure: expect.stringContaining(code),
      });
      // 2. Late evidence cannot restore access.
      changed.mockClear();
      await native.deliver();
      expect(session.snapshot()).toEqual(retired);
      expect(changed).not.toHaveBeenCalled();
      expect(native.push).not.toHaveBeenCalledWith(true);
    },
  );

  // 1. Block the Node. 2. Stage while rejection is held. 3. Release it.
  it('installs the allocation before admission rejection and cancels later retention waits', async () => {
    const held = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const native = await connectedSession();
    const { session, allocation, deliver, push, changed, accept } = native;
    native.holdRejection.mockImplementationOnce(() => {
      held.resolve();
      return release.promise;
    });
    onTestFinished(() => release.resolve());
    session.stage('createGame', { id: 'gam_one' });
    const { commandCoverage, producer } = await allocation;
    const synchronization = push.mock.contexts[0];
    if (!(synchronization instanceof AggregateNodeSynchronization)) {
      throw new Error('Expected automatic synchronization');
    }
    const { sessionId, sessionIndex, commandName } = commandCoverage[0]!;
    const rejection = {
      sessionId,
      sessionIndex,
      commandName,
      failure: {
        ...publicError,
        code: 'invalid-move',
        message: 'Move rejected',
      },
    };
    changed.mockClear();
    // 1 — The earlier allocation still blocks delivery.
    synchronization.node.admissionRejected(rejection);
    synchronization.node.connectionState(
      'blocked',
      new Error('Admission rejected'),
    );
    expect(changed).not.toHaveBeenCalled();
    expect(session.snapshot()).toMatchObject({
      node: { ...pending, admissionRejection: null },
      failure: null,
    });

    // 2 — The replica can still stage another edit.
    await deliver();
    await held.promise;
    expect(session.snapshot()).toMatchObject(installed);
    const blocked = Promise.withResolvers<void>();
    const status = producer.status.bind(producer);
    vi.spyOn(producer, 'status').mockImplementation(() => {
      const state = status();
      if (state.blockedWork) blocked.resolve();
      return state;
    });
    expect(session.stage('playX', move)).toMatchObject({ _tag: 'Success' });
    const waiting = expect(session.pushNow()).rejects.toMatchObject({
      code: 'outbox-source-inactive',
    });
    await blocked.promise;
    expect(accept).toHaveBeenCalledOnce();

    // 3 — Only the first command has an allocation.
    release.resolve();
    await waiting;
    expect(changed.mock.results.at(-1)?.value).toMatchObject({
      initialized: true,
      resources: { game: [{ board: 'X........' }] },
      node: {
        ...installed.node,
        uncertainHandoffs: 1,
        admissionRejection: rejection,
      },
      failure: 'Move rejected',
    });
    expect(push).not.toHaveBeenCalledWith(true);
  });
});
