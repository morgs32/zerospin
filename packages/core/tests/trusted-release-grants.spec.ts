import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { isContractFinalized } from '@zerospin/core/contracts/make/constructContractRelease';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecBodySchema } from '@zerospin/core/system/SystemSpecSchema';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

import { messageV1 as message } from './fixtures/messageV1.ts';

const db = makeQueryDbVersion({ models: { message } });
const selections = { message: db.findMany(message) };
const send = {
  version: 1,
  payload: { body: primitives.text() },
  operations: { create: message.operations.create },
} as const;

const authentication = {
  identity: makeIdentity({ userId: primitives.text() }),
  credentialsSchema: Schema.String,
  authenticate: () => Effect.die('unused'),
};
const authorize = () => Effect.void;

const changes = [
  'inherit',
  'withdraw',
  'withdraw and upgrade Member',
  'upgrade both',
  'lookalike',
  'upgrade Member only',
  'upgrade trusted only',
] as const;

it.each(changes)('checks Aggregate trusted grants after %s', change => {
  const definition = defineAggregateContract('sendMessage');
  const messageV1 = makeContract({
    definition,
    ...send,
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: 'msg_notice',
        attributes: { author: 'member', body: payload.body },
      }),
  });
  const messageV2 = upgradeContract({ from: messageV1, version: 2 });
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    version: 1,
    db,
    authentication,
    authorize,
    selections,
    contracts: { sendMessage: messageV1 },
  });
  const team = makeAggregate({
    definition: defineAggregate({ name: 'team' }),
    version: 1,
    models: db.models,
    actors: { member },
    contracts: { sendMessage: messageV1 },
  });
  const withdraw =
    change === 'withdraw' || change === 'withdraw and upgrade Member';
  const updateActor =
    change === 'upgrade both' ||
    change === 'upgrade Member only' ||
    change === 'withdraw and upgrade Member';
  const explicit =
    change === 'upgrade both' || change === 'upgrade trusted only';
  const teamV2 = upgradeAggregate({
    branchFrom: team,
    version: 2,
    ...(updateActor && {
      actors: {
        member: upgradeActor({
          from: member,
          contracts: { sendMessage: messageV2 },
        }),
      },
    }),
    ...(withdraw
      ? { contracts: { sendMessage: null } }
      : change === 'lookalike'
        ? {
            contracts: {
              sendMessage: makeContract({
                definition,
                ...send,
                program: ({ payload, operations }) =>
                  operations.create({
                    resourceId: 'msg_notice',
                    attributes: { author: 'member', body: payload.body },
                  }),
              }),
            },
          }
        : explicit
          ? { contracts: { sendMessage: messageV2 } }
          : {}),
  });

  const compose = () =>
    makeSystem({
      name: 'chat',
      aggregates: { team: { releases: { 1: team, 2: teamV2 } } },
    });
  if (
    change === 'lookalike' ||
    change === 'upgrade Member only' ||
    change === 'upgrade trusted only'
  ) {
    expect(compose).toThrow('Conflicting canonical contract sendMessage');
    expect(isContractFinalized(messageV1)).toBe(false);
    return;
  }
  compose();
  const canonical = updateActor ? messageV2 : messageV1;
  expect(team.contracts).toEqual({ sendMessage: messageV1 });
  expect(teamV2.contracts).toEqual(withdraw ? {} : { sendMessage: canonical });
  expect(teamV2.actors.member.contracts.sendMessage).toBe(canonical);
  if (withdraw) {
    expect(
      upgradeAggregate({ branchFrom: teamV2, version: 3 }).contracts,
    ).toEqual({});
  }
});

it.each(changes)('checks Service trusted grants after %s', change => {
  const notice = defineServiceContract('sendMessage');
  const noticeV1 = makeContract({
    definition: notice,
    ...send,
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: 'msg_notice',
        attributes: { author: 'member', body: payload.body },
      }),
  });
  const noticeV2 = upgradeContract({ from: noticeV1, version: 2 });
  const reader = makeActor({
    definition: defineServiceActor({ name: 'member' }),
    version: 1,
    db,
    authentication,
    authorize,
    selections,
    contracts: { sendMessage: noticeV1 },
  });
  const directory = makeService({
    definition: defineService({ name: 'directory' }),
    version: 1,
    models: db.models,
    actors: { member: reader },
    contracts: { sendMessage: noticeV1 },
  });
  const withdraw =
    change === 'withdraw' || change === 'withdraw and upgrade Member';
  const updateActor =
    change === 'upgrade both' ||
    change === 'upgrade Member only' ||
    change === 'withdraw and upgrade Member';
  const explicit =
    change === 'upgrade both' || change === 'upgrade trusted only';
  const directoryV2 = upgradeService({
    rebuildFrom: directory,
    version: 2,
    ...(updateActor && {
      actors: {
        member: upgradeActor({
          from: reader,
          contracts: { sendMessage: noticeV2 },
        }),
      },
    }),
    ...(withdraw
      ? { contracts: { sendMessage: null } }
      : change === 'lookalike'
        ? {
            contracts: {
              sendMessage: makeContract({
                definition: notice,
                ...send,
                program: ({ payload, operations }) =>
                  operations.create({
                    resourceId: 'msg_notice',
                    attributes: { author: 'member', body: payload.body },
                  }),
              }),
            },
          }
        : explicit
          ? { contracts: { sendMessage: noticeV2 } }
          : {}),
  });

  const compose = () =>
    makeSystem({
      name: 'chat',
      aggregates: {},
      services: { directory: { releases: { 1: directory, 2: directoryV2 } } },
    });
  if (
    change === 'lookalike' ||
    change === 'upgrade Member only' ||
    change === 'upgrade trusted only'
  ) {
    expect(compose).toThrow('Conflicting canonical contract sendMessage');
    expect(isContractFinalized(noticeV1)).toBe(false);
    return;
  }
  compose();
  const canonical = updateActor ? noticeV2 : noticeV1;
  expect(directory.contracts).toEqual({ sendMessage: noticeV1 });
  expect(directoryV2.contracts).toEqual(
    withdraw ? {} : { sendMessage: canonical },
  );
  expect(directoryV2.actors.member.contracts.sendMessage).toBe(canonical);
  if (withdraw) {
    expect(
      upgradeService({ rebuildFrom: directoryV2, version: 3 }).contracts,
    ).toEqual({});
  }
});

it('compiles an owner-only Service grant and validates the portable dispatcher and binding', () => {
  const notice = makeContract({
    definition: defineServiceContract('sendNotice'),
    ...send,
    program: ({ payload, operations }) =>
      operations.create({
        resourceId: 'msg_notice',
        attributes: { author: 'owner', body: payload.body },
      }),
  });
  const directory = makeService({
    definition: defineService({ name: 'directory' }),
    version: 1,
    models: db.models,
    scheduledContracts: { sendNotice: notice },
    onEvaluatedCommand: ({ command, scheduleCommand }) =>
      scheduleCommand(notice, {
        key: 'notice',
        at: command.outcome.finalizedAt.getTime() + 1,
        payload: { body: 'welcome' },
      }),
  });
  const compose = (scheduleDispatcher: number) =>
    makeSystem({
      name: 'notices',
      aggregates: {},
      services: {
        directory: { releases: { 1: directory }, scheduleDispatcher },
      },
    });
  expect(() => compose(2)).toThrow(/Schedule dispatcher/);

  const spec = makeSystemSpec({ system: compose(1) });
  const owner = spec.services.directory!;
  const release = owner.releases[1]!;
  expect(release.scheduledContracts).toEqual({ sendNotice: 1 });
  expect(release.trustedContracts).toEqual({});
  const decode = Schema.decodeUnknownSync(SystemSpecBodySchema);
  expect(() =>
    decode({
      ...spec,
      services: { directory: { ...owner, scheduleDispatcher: 2 } },
    }),
  ).toThrow(/Schedule dispatcher/);
  expect(() =>
    decode({
      ...spec,
      services: {
        directory: {
          ...owner,
          releases: {
            1: { ...release, scheduledContracts: { sendNotice: 2 } },
          },
        },
      },
    }),
  ).toThrow(/Owner schedule contract must match its release binding/);
});
