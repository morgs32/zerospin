import { assert, describe, expect, it } from '@effect/vitest';
import { makeReleaseSpec } from '@zerospin/core/declaration/makeReleaseSpec';
import { ReleaseSpecSchema } from '@zerospin/core/declaration/ReleaseSpecSchemas';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as server from '@zerospin/sdk/server';
import * as Schema from 'effect/Schema';

/* oxlint-disable eslint/no-restricted-imports -- Exercise Team Chatroom's actual publisher. */
import { system } from '../src/zerospin/system.ts';
import { teamV2 } from '../src/zerospin/teamV2.ts';
import { usersV1 } from '../src/zerospin/usersV1.ts';
/* oxlint-enable eslint/no-restricted-imports */

import { profileService } from './selection/profileServiceV1.ts';
import { profileSystem } from './selectionFixtures.ts';

describe('Portable subscription publishers', () => {
  const teamSpec = server.makeSystemSpec({ system });
  const usersSpec = server.makeSystemSpec({ system: profileSystem });
  it.each([
    {
      publisher: 'Team',
      spec: teamSpec,
      actor: teamSpec.aggregates.team?.actorVersions.invitationPublisher?.[1],
      reason:
        'Service subscription invitationPublisher must match its exact Aggregate Actor',
    },
    {
      publisher: 'Users',
      spec: usersSpec,
      actor:
        usersSpec.services.users?.actorVersions.memberProfilePublisher?.[1],
      reason:
        'Aggregate subscription memberProfilePublisher must match its exact Service Actor',
    },
  ])(
    'requires the opt-in on the registered $publisher Actor',
    ({ spec, actor, reason }) => {
      assert(actor);
      expect(actor.subscribable).toBe(true);
      const decode = Schema.decodeUnknownSync(SystemSpecSchema);
      expect(() => decode(spec)).not.toThrow();
      Reflect.deleteProperty(actor, 'subscribable');
      expect(() => decode(spec)).toThrow(reason);
    },
  );

  it('allows a Service publisher to expose a limited profile', () => {
    expect(Schema.is(ReleaseSpecSchema)(makeReleaseSpec(profileService))).toBe(
      true,
    );
  });

  it.each([
    ['admin', teamV2],
    ['account', usersV1],
  ] as const)('rejects publisher opt-in on %s', (name, release) => {
    const spec = makeReleaseSpec(release);
    const actor = spec.actors[name];
    assert(actor);
    Object.assign(actor, { subscribable: true });
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
      'Subscription requires a read-only Actor',
    );
  });

  it('rejects a publisher with the reserved System Actor name', () => {
    const spec = makeReleaseSpec(profileService);
    assert('service' in spec);
    const publisher = spec.actors.memberProfilePublisher;
    assert(publisher);
    Object.assign(spec.actors, { system: { ...publisher, name: 'system' } });
    Object.assign(spec.service.actors, { system: publisher.version });
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
      'Reserved Actor name system',
    );
  });

  it('decodes a limited Aggregate publisher and rejects a changed field descriptor', () => {
    const spec = makeReleaseSpec(teamV2);
    const actor = spec.actors.invitationPublisher;
    const model = actor?.exposedModels?.teamInvitation;
    assert(actor && model);
    expect(actor.subscribable).toBe(true);
    Object.assign(model, {
      attributes: model.attributes.filter(
        field => field !== 'requestedByUserId',
      ),
    });
    Reflect.deleteProperty(model.attributesShape, 'requestedByUserId');
    Reflect.deleteProperty(model.propertiesShape, 'requestedByUserId');
    const decode = Schema.decodeUnknownSync(ReleaseSpecSchema);
    expect(() => decode(spec)).not.toThrow();

    const changed = model.propertiesShape.role;
    assert(changed);
    Object.assign(model.propertiesShape, { targetUserId: changed });
    Object.assign(model.attributesShape, { targetUserId: changed });
    expect(() => decode(spec)).toThrow(
      'Actor projection must retain its canonical model facts',
    );
  });
});
