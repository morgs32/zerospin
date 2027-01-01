import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { adminV1 } from './actors/adminV1.ts';
import { invitationPublisherV1 } from './actors/invitationPublisherV1.ts';
import { inviteeV1 } from './actors/inviteeV1.ts';
import { memberV2 } from './actors/memberV2.ts';
import { acceptInvitationExtensionV1 } from './contracts/acceptInvitationExtensionV1.ts';
import { declineInvitationExtensionV1 } from './contracts/declineInvitationExtensionV1.ts';
import { publishTeamDigestV1 } from './contracts/publishTeamDigestV1.ts';
import { removeTeamMemberV2 } from './contracts/removeTeamMemberV2.ts';
import { setTeamAdminV1 } from './contracts/setTeamAdminV1.ts';
import { messageV1 } from './models/messageV1.ts';
import { teamAdminV1 } from './models/teamAdminV1.ts';
import { teamDigestV1 } from './models/teamDigestV1.ts';
import { teamInvitationV1 } from './models/teamInvitationV1.ts';
import { teamV1 } from './teamV1.ts';
import { VerifiedEmailProviderLive } from './verifiedEmailProvider.ts';

export const teamV2 = server.upgradeAggregate({
  rebuildFrom: teamV1,
  version: 2,
  models: {
    teamAdmin: teamAdminV1,
    teamInvitation: teamInvitationV1,
    teamDigest: teamDigestV1,
  },
  scheduledContracts: { publishTeamDigest: publishTeamDigestV1 },
  onEvaluatedCommand: ({ command, db, scheduleCommand }) =>
    Effect.gen(function* () {
      if (
        command.commandName !== 'sendMessage' ||
        command.outcome._tag !== 'Success' ||
        !command.operations.some(
          operation =>
            'modelName' in operation &&
            operation.modelName === messageV1.modelName &&
            operation.operationName === 'create',
        )
      ) {
        return;
      }
      const messages = yield* db.findMany(messageV1, { columns: { id: true } });
      yield* scheduleCommand(publishTeamDigestV1, {
        key: 'digest/team',
        at: command.outcome.finalizedAt.getTime() + 600_000,
        payload: {
          recipientId: null,
          throughIndex: command.aggregateIndex,
          messageCount: messages.length,
        },
      });
    }),
  contracts: {
    removeTeamMember: removeTeamMemberV2,
    setTeamAdmin: setTeamAdminV1,
  },
  actors: {
    member: memberV2,
    admin: adminV1,
    invitee: inviteeV1,
    invitationPublisher: invitationPublisherV1,
  },
  extensions: {
    acceptInvitation: acceptInvitationExtensionV1,
    declineInvitation: declineInvitationExtensionV1,
  },
  layer: VerifiedEmailProviderLive,
});
