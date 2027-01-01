import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { prefixId } from '@zerospin/core/models/prefixId';
import * as Effect from 'effect/Effect';

import { membershipV1 } from '../models/membershipV1.ts';

export const authorizeMember = ({
  db,
  identity,
}: {
  db: IContractReadDb<{ membership: typeof membershipV1 }>;
  identity: { userId: string };
}) =>
  Effect.gen(function* () {
    const member = yield* db.findFirst(membershipV1, {
      where: { id: { eq: prefixId(membershipV1, identity.userId) } },
    });
    if (!member) return yield* new ActorAccessDenied();
  });
