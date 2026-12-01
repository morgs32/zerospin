import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import { expect, it } from 'vitest';

import { makeConnectedAggregateSession } from '../src/makeConnectedAggregateSession.ts';

it('addresses the selected Aggregate instance and exact Actor release on the app origin', () => {
  const session = makeConnectedAggregateSession({
    definition: makeAggregateSessionDefinition({
      systemName: 'chat',
      aggregateName: 'team',
      aggregateVersion: 2,
      actorName: 'member',
      actorVersion: 3,
      sessionName: 'chat',
      contracts: {},
      models: {},
    }),
    layer: Layer.merge(
      Layer.succeed(ZerospinApiUrl, 'https://api.team-chat.zerospin.localhost'),
      Layer.succeed(PublishableKey, Redacted.make('public')),
    ),
    connectedUser: { userId: 'viewer', revision: 1 },
    sharedWorkerUrl: '/worker.js',
    aggregateId: 'red/blue',
  });
  expect(session.makeActorUrl('/files')).toBe(
    '/zerospin/actor/team/2/red%2Fblue/member/3/files',
  );
  expect(() => session.makeActorUrl('/../files')).toThrow();
});
