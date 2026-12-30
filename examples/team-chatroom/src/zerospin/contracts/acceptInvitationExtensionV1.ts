import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';
import { teamAdminV1 } from '../models/teamAdminV1.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';

import { acceptInvitationV1 } from './acceptInvitationV1.ts';

export const acceptInvitationExtensionV1 =
  server.makeAggregateContractExtension(acceptInvitationV1, {
    models: {
      teamInvitation: { model: teamInvitationV1, fields: ['role'] },
      membership: { model: membershipV1, fields: [] },
      teamAdmin: { model: teamAdminV1, fields: [] },
    },
    operations: {
      addMember: membershipV1.operations.create,
      grantAdmin: teamAdminV1.operations.create,
      respond: teamInvitationV1.operations.update,
    },
    program: Effect.fn('acceptInvitation')(function* (props) {
      const { db, payload, operations } = props;
      const { invitationId, userId } = payload;
      const invitation = yield* db.findFirstOrThrow(teamInvitationV1, {
        where: { id: { eq: invitationId } },
      });
      const memberId = sdk.prefixId(membershipV1, userId);
      const member = yield* db.findFirst(membershipV1, {
        where: { id: { eq: memberId } },
      });
      if (!member) {
        yield* operations.addMember({
          resourceId: memberId,
          attributes: { userId },
        });
      }
      if (invitation.role === 'admin') {
        const adminId = sdk.prefixId(teamAdminV1, userId);
        const admin = yield* db.findFirst(teamAdminV1, {
          where: { id: { eq: adminId } },
        });
        if (!admin) {
          yield* operations.grantAdmin({
            resourceId: adminId,
            attributes: { userId },
          });
        }
      }
      yield* operations.respond({
        resourceId: invitationId,
        attributes: { status: 'accepted', respondedByUserId: userId },
      });
    }),
  });
