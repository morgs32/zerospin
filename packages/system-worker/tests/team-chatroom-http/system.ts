// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the actual Team Chatroom releases.
import { system } from '../../../../examples/team-chatroom/src/zerospin/system.ts';

export { system };
export const teamV1 = system.aggregates.team.releases[1];
export const userV1 = system.aggregates.user.releases[1];

// oxlint-disable-next-line import/no-default-export -- The Workerd fixture loads the default config.
export { default } from '../../../../examples/team-chatroom/zerospin.config.ts';
