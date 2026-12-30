import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authentication } from '../authenticate.ts';
import { acceptInvitationV1 } from '../contracts/acceptInvitationV1.ts';
import { declineInvitationV1 } from '../contracts/declineInvitationV1.ts';
import type { invitationResponse } from '../contracts/invitationResponse.ts';
import { teamInvitationV1 } from '../models/teamInvitationV1.ts';
import { VerifiedEmailProvider } from '../verifiedEmailProvider.ts';
import { verifiedEmailSet } from '../verifiedEmailSet.ts';

const db = sdk.makeQueryDbVersion({
  models: { teamInvitation: teamInvitationV1 },
});

const requireRecipient = Effect.fn('requireRecipient')(function* (props: {
  db: IContractReadDb<typeof db.models>;
  payload: { invitationId: `inv_${string}`; userId: string };
  access: { verifiedInvitationIds: Effect.Effect<readonly string[] | null> };
  failures: typeof invitationResponse.failures;
}) {
  const { db, payload, access, failures } = props;
  const { invitationId, userId } = payload;
  const invitation = yield* db.findFirst(teamInvitationV1, {
    where: { id: { eq: invitationId } },
  });
  if (
    userId &&
    invitation?.status === 'pending' &&
    invitation.expiresAt > (yield* Clock.currentTimeMillis)
  ) {
    if (invitation.targetUserId === userId) return;
    if (invitation.targetEmail !== null) {
      const ids = yield* access.verifiedInvitationIds;
      if (ids === null) {
        return yield* failures.emailUnavailable.make({
          message: 'Could not verify your email address. Try again.',
        });
      }
      if (ids.includes(invitationId)) return;
    }
  }
  return yield* failures.unavailable.make({
    message: 'This invitation is no longer available to you.',
  });
});

// Recheck Clerk before original execution. Replay needs only the matching
// invitation IDs, never the user's entire address book or a new Clerk call.
const authorize = Effect.fn('authorizeInvitee')(function* (props: {
  db: IContractReadDb<typeof db.models>;
  identity: { userId: string };
}) {
  const { db, identity } = props;
  const pending = yield* db.findMany(teamInvitationV1, {
    where: {
      targetEmail: { isNotNull: true },
      status: { eq: 'pending' },
      expiresAt: { gt: yield* Clock.currentTimeMillis },
    },
    columns: { id: true, targetEmail: true },
  });
  if (!pending.length) return { verifiedInvitationIds: [] };
  const provider = yield* VerifiedEmailProvider;
  // Access runs for the entire Session. Leave direct user-ID invitations
  // usable if an unrelated email invitation triggers a failed lookup.
  const addresses = yield* Effect.option(provider.read(identity.userId));
  if (addresses._tag === 'None') return { verifiedInvitationIds: null };
  const verified = verifiedEmailSet(addresses.value);
  return {
    verifiedInvitationIds: pending.flatMap(row =>
      row.targetEmail && verified.has(row.targetEmail) ? [row.id] : [],
    ),
  };
});

export const inviteeV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'invitee' }),
  version: 1,
  authentication,
  db,
  exposedModels: {},
  selections: {},
  session: {},
  contracts: {
    acceptInvitation: acceptInvitationV1,
    declineInvitation: declineInvitationV1,
  },
  deprecated: { contracts: {} },
  accessSchema: Schema.Struct({
    verifiedInvitationIds: Schema.NullOr(Schema.Array(Schema.String)),
  }),
  authorize,
  guards: {
    acceptInvitation: requireRecipient,
    declineInvitation: requireRecipient,
  },
});
