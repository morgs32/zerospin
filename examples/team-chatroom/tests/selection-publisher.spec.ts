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

describe('Portable invitation publisher', () => {
  it('requires the publisher opt-in on the registered Team Actor', () => {
    const spec = server.makeSystemSpec({ system });
    const actor = spec.aggregates.team?.actorVersions.invitationPublisher?.[1];
    assert(actor);
    const decode = Schema.decodeUnknownSync(SystemSpecSchema);
    expect(() => decode(spec)).not.toThrow();
    Reflect.deleteProperty(actor, 'subscribable');
    expect(() => decode(spec)).toThrow(
      'Service subscription teamInvitations must match its exact Aggregate Actor',
    );
  });

  it.each([
    ['admin', teamV2, 'Subscription requires a read-only Actor'],
    ['account', usersV1, 'Only an Aggregate Actor can declare subscribable'],
  ] as const)('rejects publisher opt-in on %s', (name, release, reason) => {
    const spec = makeReleaseSpec(release);
    const actor = spec.actors[name];
    assert(actor);
    Object.assign(actor, { subscribable: true });
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
      reason,
    );
  });

  it('rejects an otherwise valid projection that omits a Team invitation attribute', () => {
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
    expect(() => Schema.decodeUnknownSync(ReleaseSpecSchema)(spec)).toThrow(
      'A subscribable Actor must expose the exact Aggregate model',
    );
  });
});
