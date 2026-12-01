import { makeConfig } from '@zerospin/core/system/make/makeConfig';

// oxlint-disable-next-line eslint/no-restricted-imports -- Run the actual Team Chat System in this Workerd fixture.
import { system } from '../../../../examples/team-chat/src/zerospin/system.ts';

export { system };

// oxlint-disable-next-line import/no-default-export -- The Workerd config alias supplies the example System.
export default makeConfig({ system, systemId: 'sys_teamchatfiles' });
