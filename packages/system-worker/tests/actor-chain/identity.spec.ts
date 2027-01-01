import { describe, expect, it } from '@effect/vitest';
import * as Effect from 'effect/Effect';

import { aggregateActorVersionRepoNameUtils as aggregate } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { serviceActorVersionRepoNameUtils as service } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.js';

describe('Actor addresses', () => {
  it.effect(
    'routes by the full verified identity across Sessions and releases',
    () =>
      Effect.gen(function* () {
        const key = {
          systemId: 'system',
          actorName: 'member',
          identity: { tenant: 'a/b', user: { id: 'alice', partition: 2 } },
          aggregateName: 'team',
          aggregateId: 'red',
          serviceName: 'directory',
          sessionId: 'first',
          nodeId: 'phone',
          actorVersion: 1,
          aggregateVersion: 1,
          serviceVersion: 1,
          role: 'member',
          selection: 'red',
        };
        const renewed = {
          ...key,
          identity: { user: { partition: 2, id: 'alice' }, tenant: 'a/b' },
          sessionId: 'second',
          nodeId: 'desktop',
          actorVersion: 2,
          aggregateVersion: 2,
          serviceVersion: 2,
          role: 'admin',
          selection: 'blue',
        };
        const a = yield* aggregate.makeName(key);
        const s = yield* service.makeName(key);
        expect(yield* aggregate.makeName(renewed)).not.toBe(a);
        expect(
          yield* aggregate.makeName({
            ...renewed,
            aggregateVersion: key.aggregateVersion,
            actorVersion: key.actorVersion,
          }),
        ).toBe(a);
        expect(yield* service.makeName(renewed)).not.toBe(s);
        expect(
          yield* service.makeName({
            ...renewed,
            serviceVersion: key.serviceVersion,
            actorVersion: key.actorVersion,
          }),
        ).toBe(s);
        expect(yield* aggregate.parseName(a)).toEqual({
          systemId: key.systemId,
          actorName: key.actorName,
          identity: key.identity,
          aggregateName: key.aggregateName,
          aggregateId: key.aggregateId,
          aggregateVersion: key.aggregateVersion,
          actorVersion: key.actorVersion,
        });
        expect(yield* service.parseName(s)).toEqual({
          systemId: key.systemId,
          actorName: key.actorName,
          identity: key.identity,
          serviceName: key.serviceName,
          serviceVersion: key.serviceVersion,
          actorVersion: key.actorVersion,
        });
        const distinctActors = [
          { systemId: 'other' },
          { actorName: 'guest' },
          { identity: { ...key.identity, user: { id: 'bob', partition: 2 } } },
          { identity: { ...key.identity, tenant: 'other' } },
        ];
        for (const change of distinctActors) {
          expect(yield* aggregate.makeName({ ...key, ...change })).not.toBe(a);
          expect(yield* service.makeName({ ...key, ...change })).not.toBe(s);
        }
        expect(
          yield* aggregate.makeName({ ...key, aggregateId: 'blue' }),
        ).not.toBe(a);
        expect(
          yield* aggregate.makeName({ ...key, aggregateName: 'other' }),
        ).not.toBe(a);
        expect(
          yield* service.makeName({ ...key, serviceName: 'other' }),
        ).not.toBe(s);
      }),
  );
});
