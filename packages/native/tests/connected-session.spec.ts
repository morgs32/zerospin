import { it } from '@effect/vitest';
import { AggregateNodeSynchronization } from '@zerospin/browser/AggregateNode/AggregateNodeSynchronization';
import * as transport from '@zerospin/browser/AggregateNode/receiveCommandRows';
import { pagedAggregateTables as aggregateNodeTables } from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import { describe, expect, onTestFinished, vi } from 'vitest';

import { moderatorTeamSession } from '../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';
import { stagedPayloads } from '../../system-worker/tests/team-chatroom-identity/stagedPayloads.ts';
import { decodeAggregateNativeSessionInputs } from '../src/decodeAggregateNativeSessionInputs.ts';
import { makeNativeSession } from '../src/makeNativeSession.ts';

import {
  connectedSession,
  game,
  inputs,
  nativeFiles,
} from './connectedNative.ts';

const installed = {
  initialized: true,
  resources: { game: [{ board: '.........' }] },
  node: { uncertainHandoffs: 0, nodeIndex: 2, pushIndex: 1 },
};
const pending = { uncertainHandoffs: 1, nodeIndex: 1, pushIndex: 0 };
const move = { id: 'gam_one', board: '.........', square: 0 };
const replaced = { code: 'outbox-source-replaced' };
const otherUser = { ...inputs.claims, identity: { userId: 'user_other' } };
const publicError = {
  _tag: 'ZerospinError',
  status: null,
  extra: null,
} as const;

function ticketFailure(code: string, status: number) {
  return {
    createWebSocketTicket: async () => ({
      link: null,
      result: {
        _tag: 'Failure',
        failure: { ...publicError, code, message: code, status },
      },
    }),
  };
}

describe('connected Native Session', () => {
  it.each([
    { name: 'expired ticket', code: 'session-access-expired' },
    {
      name: 'credential provider failure',
      code: 'node-credentials-unavailable',
    },
  ])(
    'keeps cached staging on first reconnect after $name',
    async ({ code }) => {
      const native = await connectedSession();
      native.session.stage('createGame', { id: 'gam_one' });
      await native.allocation;
      await native.deliver();
      await native.session.dispose();
      await native.freshView();
      vi.stubGlobal('navigator', undefined);
      const getCredentials = vi.fn(async () => ({}));
      if (code === 'node-credentials-unavailable') {
        getCredentials.mockRejectedValueOnce(
          makeZerospinError('session-access-revoked'),
        );
      } else {
        native.openSession.mockReturnValueOnce(ticketFailure(code, 401));
      }
      const reopened = await makeNativeSession({
        ...game,
        getCredentials,
        changed: vi.fn(),
      });
      onTestFinished(reopened.dispose);
      expect(reopened.snapshot()).toMatchObject(installed);
      expect(reopened.stage('playX', move)).toMatchObject({
        _tag: 'Success',
        success: { sessionIndex: 2 },
      });
      expect(native.readResourceChanges).toHaveBeenCalledOnce();
      vi.stubGlobal('navigator', { onLine: false });
      await reopened.resume();
      expect(reopened.snapshot()).toMatchObject({ initialized: true });
    },
  );

  it('allows cached staging after an expired credential on explicit resume', async () => {
    const native = await connectedSession();
    const { session } = native;
    await session.suspend();
    native.renewSession.mockReturnValueOnce(
      ticketFailure('session-access-expired', 401),
    );
    await expect(session.resume()).rejects.toMatchObject({
      code: 'session-access-expired',
    });
    expect(session.stage('createGame', { id: 'gam_one' })).toMatchObject({
      _tag: 'Success',
    });
    await native.allocation;
    await native.deliver();
    await session.resume();
    expect(session.snapshot()).toMatchObject(installed);
  });

  const identity = { userId: 'user_bob', organizationId: 'org_acme' };
  const otherOrganization = { ...identity, organizationId: 'org_other' };
  const message = {
    messageId: 'msg_bob',
    body: 'Hello Red',
    attachments: [{ assetId: 'note.txt' }],
  };

  async function teamSession() {
    const props = {
      sessionDefinition: moderatorTeamSession,
      configuration: { ...game.configuration, aggregateId: 'red', identity },
      changed: vi.fn(),
    };
    const { request, claims } = decodeAggregateNativeSessionInputs(props);
    const createdAt = new Date(0);
    const native = await nativeFiles(
      request,
      claims,
      ['user_alice', 'user_bob'].map(userId => ({
        modelName: 'membership',
        id: 'mem_' + userId,
        userId,
        version: 1,
        createdAt,
        updatedAt: createdAt,
      })),
    );
    const verified = {
      ...claims,
      projection: { organizationId: 'org_acme' },
      expiresAt: 2000000000000,
    };
    native.snapshot.claims = verified;
    vi.stubGlobal('navigator', { onLine: true });
    const readOriginal = async () => {
      const [metadata] = await native.node
        .select()
        .from(aggregateNodeTables.metadata);
      const [original] = await native.node
        .select()
        .from(aggregateNodeTables.commands);
      return {
        ...original,
        nodeId: metadata?.nodeId,
        aggregateId: metadata?.aggregateId,
      };
    };
    const session = await makeNativeSession(props);
    vi.stubGlobal('navigator', { onLine: false });
    onTestFinished(session.dispose);
    return { native, props, session, verified, readOriginal };
  }

  it.each([
    { name: 'the matching user', senderUserId: 'user_bob' },
    { name: 'a different user', senderUserId: 'user_alice' },
    { name: 'explicit undefined', senderUserId: undefined },
  ])(
    'rejects $name in the protected sender before staging',
    async ({ senderUserId }) => {
      const { session, native } = await teamSession();
      expect(
        session.stage('sendMessage', { ...message, senderUserId }),
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'session-protected-payload-field' },
      });
      expect(session.snapshot()).toMatchObject({
        resources: { message: [] },
        node: { uncertainHandoffs: 0, pushIndex: 0 },
      });

      expect(
        await native.node.select().from(aggregateNodeTables.commands),
      ).toEqual([]);
      expect(await native.replica.values(sql`SELECT 1 FROM commands`)).toEqual(
        [],
      );
    },
  );

  it('renews the same verified Team identity without changing the retained submission', async () => {
    const { session, native, verified, readOriginal } = await teamSession();
    expect(session.stage('sendMessage', message)).toMatchObject({
      _tag: 'Success',
      success: { sessionIndex: 1 },
    });
    await expect(session.pushNow()).rejects.toMatchObject({
      code: 'node-offline',
    });
    const original = await readOriginal();
    expect(original).toMatchObject({
      pushIndex: 1,
      aggregateId: 'red',
      commandName: 'sendMessage',
      claims: verified,
      payload: stagedPayloads.user_bob,
    });
    await session.suspend();
    native.snapshot.claims = { ...verified, expiresAt: 2100000000000 };
    await session.resume();
    expect(native.openSession).toHaveBeenCalledOnce();
    expect(native.renewSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        openProof: { signature: 'native-proof', expiresAt: verified.expiresAt },
      }),
    );
    expect(await readOriginal()).toEqual(original);
    await session.suspend();
    native.snapshot.claims = { ...verified, projection: {} };
    await expect(session.resume()).rejects.toMatchObject({
      code: 'node-authentication-rejected',
    });
    expect(await readOriginal()).toEqual(original);
  });

  it.each([
    {
      name: 'organization',
      selection: { localAccountId: 'guest', identity: otherOrganization },
    },
    {
      name: 'user in the same projection',
      selection: {
        localAccountId: 'guest',
        identity: { ...identity, userId: 'user_alice' },
      },
    },
    {
      name: 'local account',
      selection: { localAccountId: 'second', identity },
    },
  ])(
    'restores the original Team producer after switching $name',
    async ({ selection }) => {
      const { session, native, props, verified, readOriginal } =
        await teamSession();
      // 1 — Leave the first user's complete original pending.
      expect(session.stage('sendMessage', message)).toMatchObject({
        _tag: 'Success',
      });
      await expect(session.pushNow()).rejects.toMatchObject({
        code: 'node-offline',
      });
      const original = await readOriginal();
      expect(original).toMatchObject({
        payload: stagedPayloads.user_bob,
        pushIndex: 1,
      });
      await session.dispose();

      // 2 — The new identity must select a different producer, even when its projection is identical.
      await native.freshPair();
      const { userId, organizationId } = selection.identity;
      native.snapshot.claims = {
        ...verified,
        identity: selection.identity,
        projection: { organizationId },
      };
      vi.stubGlobal('navigator', { onLine: true });
      const switched = await makeNativeSession({
        ...props,
        configuration: { ...props.configuration, ...selection },
      });
      onTestFinished(switched.dispose);
      expect(switched.snapshot()).toMatchObject({
        resources: { message: [] },
        node: { pushIndex: 0, uncertainHandoffs: 0 },
      });
      expect(switched.stage('sendMessage', message)).toMatchObject({
        _tag: 'Success',
      });
      expect(switched.snapshot()).toMatchObject({
        resources: { message: [{ senderUserId: userId }] },
      });
      await switched.dispose();

      // 3 — The original producer and command remain available offline.
      vi.stubGlobal('navigator', { onLine: false });
      await native.freshView();
      const reopened = await makeNativeSession(props);
      onTestFinished(reopened.dispose);
      expect(native.openSession).toHaveBeenCalledTimes(2);
      expect(reopened.snapshot()).toMatchObject({
        resources: { message: [{ senderUserId: 'user_bob' }] },
        node: { pushIndex: 1, uncertainHandoffs: 0 },
      });
      expect(await readOriginal()).toEqual(original);
    },
  );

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
        { sessionIndex: 1, nodeIndex: 2, pushIndex: 1 },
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

  it('preserves the producer during an outage', async () => {
    const native = await connectedSession();
    const { session, renewSession } = native;
    session.stage('createGame', { id: 'gam_one' });
    const { producer } = await native.allocation;
    await native.deliver();
    const original = await producer.nextPush();
    if (!original) throw new Error('Expected the pending Game command');
    await session.suspend();
    const unavailable = 'session-access-unavailable';
    renewSession.mockReturnValueOnce(ticketFailure(unavailable, 503));
    await expect(session.resume()).rejects.toMatchObject({ code: unavailable });
    await session.resume();
    expect(await producer.nextPush()).toEqual(original);
    expect(session.snapshot()).toMatchObject(installed);
  });

  it('requires a fresh snapshot and producer after confirmed revocation', async () => {
    const native = await connectedSession();
    const { session, renewSession } = native;
    session.stage('createGame', { id: 'gam_one' });
    const { producer } = await native.allocation;
    await native.deliver();
    const original = await producer.nextPush();
    if (!original) throw new Error('Expected the pending Game command');
    await session.suspend();
    const revoked = 'session-access-revoked';
    renewSession.mockReturnValueOnce(ticketFailure(revoked, 403));
    await expect(session.resume()).rejects.toMatchObject({ code: revoked });
    expect(session.snapshot()).toEqual({
      initialized: false,
      resources: {},
      node: null,
      failure: expect.stringContaining(revoked),
    });
    await expect(session.resume()).rejects.toMatchObject({ code: revoked });
    await session.dispose();

    await native.freshPair();
    vi.stubGlobal('navigator', { onLine: true });
    const regranted = await makeNativeSession({ ...game, changed: vi.fn() });
    onTestFinished(regranted.dispose);
    expect(native.readResourceChanges).toHaveBeenCalledTimes(2);
    expect(regranted.snapshot()).toMatchObject({
      initialized: true,
      resources: { game: [] },
      node: {
        nodeId: expect.not.stringMatching(original.nodeId),
        pushIndex: 0,
        uncertainHandoffs: 0,
      },
    });
  });

  // 1. Pause authentication. 2. Suspend before the reply.
  it('cancels a resume still verifying identity when suspension wins', async () => {
    const {
      session,
      snapshot,
      snapshots,
      changed,
      createWebSocketTicket,
      push,
    } = await connectedSession();
    const verifying = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await session.suspend();
    changed.mockClear();
    // 1. Hold the successful response.
    createWebSocketTicket.mockImplementationOnce(async () => {
      verifying.resolve();
      await release.promise;
      return {
        link: null,
        result: {
          _tag: 'Success',
          success: {
            ...snapshot,
            ticket: 'late',
            openProof: { signature: 'late', expiresAt: null },
          },
        },
      };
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
    vi.stubGlobal('navigator', { onLine: true });
    session.stage('createGame', { id: 'gam_one' });
    const { producer, commandCoverage } = await native.allocation;
    const { sessionId, sessionIndex, commandName } = commandCoverage[0]!;
    const failure = {
      ...publicError,
      code: 'operation-unique-conflict',
      message: 'Game already exists',
    };
    // 1. The held allocation keeps the final out of the originating Session.
    const original = await producer.nextPush();
    if (!original || !('nodeId' in original))
      throw new Error('Expected the retained original');
    const { claims: _claims, ...command } = original;
    const through = { aggregateIndex: 1, dispositionChainHash: '1'.repeat(64) };
    const finalizedAt = new Date('2026-03-12T00:00:00Z');
    native.deliverFrame({
      type: 'livePatch',
      from: { aggregateIndex: 0, dispositionChainHash: '0'.repeat(64) },
      through,
      view: native.viewFor(through),
      delta: { upserted: [], deleted: [] },
      resolutions: [
        {
          ...command,
          id: 'cmd_conflict',
          ...through,
          identity: { userId: 'user_one' },
          outcome: { _tag: 'Failure', failure, finalizedAt },
        },
      ],
    });
    await expect
      .poll(async () => (await producer.synchronizationProgress()).outcomeIndex)
      .toBe(1);
    await session.dispose();
    await native.deliver();

    // 2. The saved submission identity still matches the private resolution.
    vi.stubGlobal('navigator', { onLine: false });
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
    expect(await reopened.readSubmissions({ limit: 10 })).toMatchObject([
      {
        pushIndex: 1,
        outcome: { _tag: 'Failure', failure, finalizedAt },
      },
    ]);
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
        ? {
            _tag: 'Success',
            success: {
              ...snapshot,
              claims,
              ticket: 'other',
              openProof: { signature: 'other', expiresAt: null },
            },
          }
        : {
            _tag: 'Failure',
            failure: { ...publicError, code, message: code, status: 403 },
          };
      // 1. Reconnect and renew while the allocation delivery is held.
      native.disconnect();
      native.renewSession.mockReturnValueOnce({
        createWebSocketTicket: async () => ({ link: null, result }),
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

      await session.dispose();
      vi.stubGlobal('navigator', { onLine: code === 'session-access-revoked' });
      await native.freshPair();
      const restored = await makeNativeSession({ ...game, changed: vi.fn() });
      onTestFinished(restored.dispose);
      if (code === 'session-access-revoked') {
        expect(restored.snapshot()).toMatchObject({
          initialized: true,
          resources: { game: [] },
          node: { pushIndex: 0 },
        });
        expect(native.readResourceChanges).toHaveBeenCalledTimes(2);
      } else {
        expect(restored.snapshot()).toMatchObject(installed);
        expect(native.readResourceChanges).toHaveBeenCalledOnce();
      }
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
    await synchronization.node.admissionRejected(rejection);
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
      resources: { game: [] },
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
