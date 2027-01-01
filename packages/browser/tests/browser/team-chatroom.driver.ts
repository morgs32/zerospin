import { selectConnectedUser } from '@zerospin/browser/connectedUser';
import { makeConnectedAggregateSession } from '@zerospin/browser/makeConnectedAggregateSession';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';

import { memberTeamSession } from '../../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';
import { moderatorTeamSession } from '../../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';
import { waitForReplica } from '../aggregate-public.browser.ts';

import * as worker from './team-chatroom.worker?sharedworker&url';

export async function open(
  actor: 'member' | 'moderator',
  initialAssertion = 'bob-moderator',
) {
  const member = actor === 'member';
  const userId = 'local-team';
  const { revision } = await selectConnectedUser(userId);
  let assertion = initialAssertion;
  const channel = new BroadcastChannel(
    member ? 'team-peer-network' : 'team-network',
  );
  if (!member) {
    channel.onmessage = ({ data }) => {
      if (data === 'reconnected') window.dispatchEvent(new Event('online'));
    };
  }
  const session = makeConnectedAggregateSession({
    definition: member ? memberTeamSession : moderatorTeamSession,
    aggregateId: 'renewal',
    connectedUser: {
      userId,
      revision,
      getCredentials: () =>
        Effect.succeed(member ? { token: 'alice-member' } : { assertion }),
    },
    sharedWorkerUrl: worker.default + '?' + actor,
    layer: Layer.merge(
      Layer.succeed(ZerospinApiUrl, window.location.origin),
      Layer.succeed(PublishableKey, Redacted.make('pk_dev')),
    ),
  });
  await session.initialize();
  const state = session.store.getState;
  await waitForReplica(
    session,
    () => state().nodeState?.synchronization === 'online',
  );
  const controls = Array.from(
    zerospinDevtoolsStore.getState().aggregateSessionsById.values(),
  ).find(entry => entry.sessionDefinition.actorName === actor);
  const pause = async (pushPaused: boolean) => {
    const result = await controls?.setPushPaused?.({ pushPaused });
    if (result?._tag !== 'Success') {
      throw new Error('Missing Team push controls');
    }
  };
  const read = () => {
    const { initialized, nodeState, aggregateIndex } = state();
    if (!initialized || !nodeState) throw new Error('Missing Team snapshot');
    const { db } = initialized;
    const messages = db.query.message.findMany().sync();
    const message = messages.find(row => row.id === 'msg_shared');
    const commands = db
      .select()
      .from(aggregateSessionRepoDbConfig.schema.commands)
      .all()
      .map(row => {
        const { aggregateIndex, pushIndex, payload, failure } = session.runSync(
          aggregateSessionRepoDbConfig.tables.commands.decodeRow(row),
        );
        return { aggregateIndex, pushIndex, payload, failure };
      });
    const memberships = db.query.membership.findMany().sync();
    const scheduleMarker = memberships.find(
      row => row.userId === 'user_schedule_marker',
    );
    return {
      ...nodeState,
      aggregateIndex,
      message,
      messages,
      memberships: memberships.map(row => row.userId),
      commands,
      scheduleMarker,
    };
  };
  function waitForMessage(message: string) {
    return new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        channel.removeEventListener('message', listener);
        reject(new Error('Team browser fixture did not receive ' + message));
      }, 15_000);
      const listener = (event: MessageEvent) => {
        if (event.data !== message) return;
        clearTimeout(timeout);
        channel.removeEventListener('message', listener);
        resolve();
      };
      channel.addEventListener('message', listener);
    });
  }
  let droppedPatch: Promise<void> | undefined;
  let heldPage: Promise<void> | undefined;
  return {
    session,
    stageAggregateSessionCommand,
    pause,
    async dispose() {
      channel.close();
      await session.dispose();
    },
    async network(synchronization: 'online' | 'offline') {
      if (member) throw new Error('Only the moderator goes offline');
      if (synchronization === 'offline') await pause(true);
      channel.postMessage(synchronization);
      await waitForReplica(
        session,
        () => state().nodeState?.synchronization === synchronization,
      );
    },
    async dropNextLivePatch({
      interruptRecovery = false,
      disconnect = false,
    } = {}) {
      if (member) throw new Error('Only the moderator can drop a test frame');
      droppedPatch = waitForMessage('dropped-live-patch');
      const armed = waitForMessage('drop-next-patch-armed');
      channel.postMessage(
        interruptRecovery
          ? 'interrupt-next-recovery'
          : disconnect
            ? 'disconnect-after-drop'
            : 'drop-next-patch',
      );
      await armed;
    },
    waitForDroppedPatch: () => droppedPatch,
    async holdResourceContinuation() {
      heldPage = waitForMessage('resource-continuation-held');
      const armed = waitForMessage('resource-hold-armed');
      channel.postMessage('hold-resource-continuation');
      await armed;
    },
    waitForHeldPage: () => heldPage,
    releaseResourceContinuation() {
      channel.postMessage('release-resource-continuation');
    },
    resumeNetwork() {
      channel.postMessage('online');
    },
    async renewAndResume() {
      assertion = 'bob-renewed';
      await pause(false);
    },
    async readWhen(ready: (snapshot: ReturnType<typeof read>) => boolean) {
      await waitForReplica(
        session,
        () => state().initialized !== null && ready(read()),
      );
      const snapshot = read();
      // Read the socket trace after SQLite reaches the requested position.
      const observed = new Promise<{ expired: number; pushes: unknown[] }>(
        resolve => {
          const listener = (event: MessageEvent) => {
            if (!Array.isArray(event.data?.pushes)) return;
            channel.removeEventListener('message', listener);
            resolve(event.data);
          };
          channel.addEventListener('message', listener);
        },
      );
      channel.postMessage('observations');
      return { ...snapshot, ...(await observed) };
    },
  };
}
