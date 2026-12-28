import { makeConfig } from '@zerospin/core/system/make/makeConfig';

// oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the Team Chatroom reverse selection.
import { profileSystem } from '../../../../../examples/team-chatroom/tests/selectionFixtures.ts';

export const system = profileSystem;

// oxlint-disable-next-line import/no-default-export -- Workerd loads the fixture config.
export default makeConfig({ system });
