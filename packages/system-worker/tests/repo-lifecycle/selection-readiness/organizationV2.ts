import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Reuse the Organization whose profiles are selected by Aggregate ID.
import { organization } from '../../../../../examples/team-chatroom/tests/selection/organizationV1.ts';
import { receiveCommandV1 } from '../../declarations/contracts/receiveCommandV1.ts';

export const organizationV2 = upgradeAggregate({
  branchFrom: organization,
  version: 2,
  actors: {
    system: makeActor({
      definition: defineAggregateActor({ name: 'system' }),
      version: 2,
      db: makeQueryDbVersion({ models: {} }),
      selections: {},
      contracts: { receiveCommand: receiveCommandV1 },
    }),
  },
});
