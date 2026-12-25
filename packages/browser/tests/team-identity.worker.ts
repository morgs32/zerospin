import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import { RpcTarget } from 'capnweb';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { memberTeamSession } from '../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';
import { moderatorTeamSession } from '../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

import {
  hostCommandAssignments,
  installHostRecoveryTransport,
  sqliteWasmUrl,
  type IHostBackendObservation,
} from './aggregate-host.browser.ts';
import { chatUserTeamSession } from './chatUserTeamSession.ts';

// Model the two verified wire responses. The actual credentials and grant
// compilation are exercised separately by the workerd test.
const params = new URL(import.meta.url).searchParams;
const deadline = 4102444800000;
const clockChannel = params.get('clock');
if (clockChannel) {
  // Only this test's SharedWorker advances to the idle Session's deadline.
  const channel = new BroadcastChannel(clockChannel);
  channel.onmessage = () => {
    Effect.runSync(Clock.Clock).currentTimeMillisUnsafe = () => deadline;
    channel.postMessage('expired');
    channel.close();
  };
}
const member = params.get('actor') === 'member';
const senderKey = params.get('senderKey') ?? 'userId';
const sender = member ? 'user_alice' : 'user_bob';
const memberSession =
  senderKey === 'chatUserId' ? chatUserTeamSession : memberTeamSession;
const sessionDefinition = member ? memberSession : moderatorTeamSession;
const organizationId = 'org_acme';
const identity = member
  ? { [senderKey]: sender }
  : { [senderKey]: sender, organizationId };
const claims = {
  projection: {},
  aggregateId: 'red',
  identity,
  claims: member ? {} : { role: 'moderator' },
  identityBindings: {
    sendMessage: {
      contractVersion: 2,
      identityBindings: { senderUserId: senderKey },
    },
  },
};
const authenticated = { aggregateId: 'red', environment: 'production', claims };
const now = new Date('2026-10-27T00:00:00.000Z');

class TeamGateway extends RpcTarget {
  private response = authenticated;
  private assertion: string | undefined;
  private renewing = false;
  private expiresAt: number | null = null;

  constructor(private readonly observation: IHostBackendObservation) {
    super();
  }

  aggregate() {
    return this;
  }

  authenticate(request: { credentials: { assertion?: string } }) {
    // Exercise an authorization-only change, then an organization selection,
    // and finally another organization for the same local account.
    const { assertion } = request.credentials;
    this.assertion = assertion;
    this.expiresAt =
      assertion === 'renewed'
        ? deadline + 60_000
        : assertion === 'expiring' || assertion === 'idle'
          ? deadline
          : null;
    const role =
      assertion === 'editor' || assertion === 'selected'
        ? 'editor'
        : 'moderator';
    this.response = {
      ...authenticated,
      claims: {
        ...claims,
        ...(this.expiresAt === null ? {} : { expiresAt: this.expiresAt }),
        claims: member ? {} : { role },
        projection: assertion === 'selected' ? { organizationId } : {},
        identity:
          assertion === 'newOrg'
            ? { ...identity, organizationId: 'org_omega' }
            : identity,
      },
    };
    return this;
  }

  openSession(request: { expectedUserId?: string }) {
    this.observation.record({ type: 'session-opened' });
    if (request.expectedUserId !== undefined) {
      throw new Error('The local account cannot select the authenticated user');
    }
    return this;
  }

  renewSession(request: {
    openProof: { signature: string; expiresAt: number | null };
  }) {
    this.renewing = true;
    if (request.openProof.expiresAt === deadline + 60_000) {
      this.observation.record({ type: 'renewed-proof' });
    }
    if (request.openProof.signature !== 'team-open') {
      throw new Error('Missing proof of the initial Team Session');
    }
    return this;
  }

  createWebSocketTicket() {
    if (this.renewing && this.assertion === 'expiring') {
      const code = 'session-access-expired';
      this.observation.record({ type: code });
      return {
        link: null,
        result: {
          _tag: 'Failure',
          failure: {
            _tag: 'ZerospinError',
            code,
            message: code,
            status: 401,
            cause: null,
            extra: null,
          },
        },
      };
    }
    this.observation.record({
      type: this.assertion === 'renewed' ? 'renewed-ticket' : 'initial-ticket',
    });
    return {
      link: null,
      result: {
        _tag: 'Success',
        success: {
          ...this.response,
          ticket: 'fixture',
          ...(this.assertion === 'missing-proof'
            ? {}
            : {
                openProof: {
                  signature: 'team-open',
                  expiresAt: this.expiresAt,
                },
              }),
        },
      },
    };
  }

  getSnapshot() {
    this.observation.record({ type: 'snapshot' });
    const {
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      sessionName,
    } = sessionDefinition;
    return {
      link: null,
      result: {
        _tag: 'Success',
        success: {
          ...this.response,
          aggregateName,
          aggregateVersion,
          actorName,
          actorVersion,
          sessionName,
          aggregateIndex: 0,
          dispositionChainHash: '0'.repeat(64),
          resolvedThrough: 0,
          resources: ['user_alice', 'user_bob'].map(userId => ({
            modelName: 'membership',
            version: 1,
            id: 'mem_' + userId,
            userId,
            createdAt: now,
            updatedAt: now,
          })),
        },
      },
    };
  }
}

const assignment = hostCommandAssignments('team');
installHostRecoveryTransport({
  gateway: (_, observation) => new TeamGateway(observation),
  reply(message) {
    if (message.type === 'resume') {
      return {
        type: 'replay-complete',
        aggregateIndex: message.aggregateIndex,
        dispositionChainHash: message.dispositionChainHash,
        outcomeIndex: message.outcomeIndex,
      };
    }
    const { command } = message;
    if (!command || command.contractVersion !== 2) {
      throw new Error('Expected sendMessage@2');
    }
    const { senderUserId, messageId, body } = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          senderUserId: Schema.String,
          messageId: Schema.String,
          body: Schema.String,
        }),
      ),
    )(command.payload);
    if (senderUserId !== sender) {
      throw new Error('Unexpected sender on reconnect');
    }
    const accepted = assignment(command.nodeId, command.pushIndex);
    if (!accepted) throw new Error('Unexpected repeated submission');
    const { id, index } = accepted;
    return [
      {
        type: 'aggregateCommandAdmission',
        admission: { _tag: 'Admitted', id },
        pushIndex: command.pushIndex,
      },
      {
        type: 'commands',
        commands: [
          {
            id,
            commandName: 'sendMessage',
            aggregateIndex: index,
            pushIndex: command.pushIndex,
            dispositionChainHash: index.toString(16).padStart(64, '0'),
            failure: null,
            delta: {
              upserted: [
                {
                  modelName: 'message',
                  version: 1,
                  id: messageId,
                  senderUserId,
                  body,
                  createdAt: now.toISOString(),
                  updatedAt: now.toISOString(),
                },
              ],
              deleted: [],
            },
          },
        ],
      },
    ];
  },
});
makeSharedWorker({ sessionDefinition, sqliteWasmUrl });
