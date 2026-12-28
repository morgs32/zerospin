import { makeConfig } from '@zerospin/core/system/make/makeConfig';

// oxlint-disable-next-line eslint/no-restricted-imports -- The same declared selections drive replay and hosted activation.
import { profileSystem } from '../../../../../examples/team-chatroom/tests/selectionFixtures.ts';

export const system = profileSystem;
export const organization = system.aggregates.organization.releases[1];
export const profileService = system.services.users.releases[1];

// oxlint-disable-next-line import/no-default-export -- The Workerd fixture loads its System from this module.
export default makeConfig({ system });
