import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { mediaLibraryStorage } from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Run the actual Team Chat System in this Workerd fixture.
import { system as teamChat } from '../../../../examples/team-chat/src/zerospin/system.ts';

const team = teamChat.aggregates.team.releases[1];
const attachments = teamChat.services.attachments.releases[1];

// Only the Workerd fixture declares an Actor with public upload authority.
const uploadTest = makeAggregateActorRelease(
  { name: 'uploadTest' },
  {
    version: 1,
    db: makeQueryDbVersion({ models: {} }),
    selections: {},
    exposedModels: {},
    contracts: {},
    authentication: team.actors.teamMember.authentication,
    http: {
      POST: {
        '/files': ({ request, env }) =>
          Effect.runPromise(
            attachments
              .upload(request)
              .pipe(Effect.provide(mediaLibraryStorage(env))),
          ),
      },
    },
  },
);

export const teamV1 = makeAggregateRelease(team.definition, {
  version: 1,
  models: team.models,
  system: team.system,
  actors: { ...team.actors, uploadTest },
});

export const system = makeSystem({
  name: teamChat.name,
  services: teamChat.services,
  aggregates: { team: { releases: { 1: teamV1 } } },
});

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias supplies the example System.
export default makeConfig({ system, systemId: 'sys_teamchatfiles' });
