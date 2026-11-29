import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/sdk';

import { teamV1 } from './src/team';

export const ownerReleaseSources = {
  aggregates: { team: { 1: { module: './src/team.ts', export: 'teamV1' } } },
};
export default makeConfig({
  systemId: 'sys_teamchat',
  system: makeSystem({
    name: 'team-chat',
    aggregates: { team: { releases: { 1: teamV1 } } },
  }),
});
