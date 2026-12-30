import * as server from '@zerospin/sdk/server';

import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

import { declineInvitationV1 } from './declineInvitationV1.ts';

export const declineInvitationExtensionV1 =
  server.makeAggregateContractExtension(declineInvitationV1, {
    models: { teamInvitation: { model: teamInvitationV1, fields: [] } },
    operations: { respond: teamInvitationV1.operations.update },
    program: props => {
      const { payload, operations } = props;
      return operations.respond({
        resourceId: payload.invitationId,
        attributes: { status: 'declined', respondedByUserId: payload.userId },
      });
    },
  });
