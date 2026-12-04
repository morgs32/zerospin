import { expect, it } from '@effect/vitest';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { domainsV1 } from './fixtures/service-api-dependencies/domainsV1.ts';
import { domainsWithMissingMethodV1 } from './fixtures/service-api-dependencies/domainsWithMissingMethodV1.ts';
import { lookupUsernameV1 } from './fixtures/service-api-dependencies/lookupUsernameV1.ts';
import { unregisteredUsersV1 } from './fixtures/service-api-dependencies/unregisteredUsersV1.ts';
import {
  usersV1,
  findUsername,
} from './fixtures/service-api-dependencies/usersV1.ts';
import { usersV2 } from './fixtures/service-api-dependencies/usersV2.ts';

it.effect(
  'executes a selected method and retains its exact release pin with v2 registered',
  () =>
    Effect.gen(function* () {
      const system = makeSystem({
        name: 'directory',
        aggregates: {},
        services: {
          users: { releases: { 1: usersV1, 2: usersV2 } },
          domains: { releases: { 1: domainsV1 } },
        },
      });
      const spec = makeSystemSpec({ system });
      expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
      expect(
        getReleaseDependencies(spec, {
          serviceName: 'domains',
          serviceVersion: 1,
        }),
      ).toEqual([
        {
          caller: 'lookupUsername',
          binding: 'read',
          release: { serviceName: 'users', serviceVersion: 1 },
          method: 'findUsername',
        },
      ]);
      const observation = yield* executeExternalRequest({
        external: lookupUsernameV1.external,
        payload: {},
        readServiceApi: (alias, release, name, input) => {
          expect([alias, release, name]).toEqual([
            'users',
            usersV1,
            'findUsername',
          ]);
          return findUsername.execute(
            undefined,
            Schema.decodeUnknownSync(findUsername.input)(input),
          );
        },
      });
      expect(observation).toMatchObject({ _tag: 'Success', success: 'morgan' });
    }),
);

it('rejects an unregistered release object and an unbound read method', () => {
  expect(() =>
    makeSystem({
      name: 'directory',
      aggregates: {},
      services: {
        domains: {
          releases: {
            // @ts-expect-error Domains requires Users v1 in this System.
            1: domainsV1,
          },
        },
      },
    }),
  ).toThrow(/exact users@1/);
  expect(() =>
    makeSystem({
      name: 'directory',
      aggregates: {},
      services: {
        users: { releases: { 1: usersV1 } },
        domains: { releases: { 1: domainsWithMissingMethodV1 } },
      },
    }),
  ).toThrow(/exact users@1/);
  expect(() =>
    makeSystem({
      name: 'directory',
      aggregates: {},
      services: {
        users: { releases: { 1: unregisteredUsersV1 } },
        domains: { releases: { 1: domainsV1 } },
      },
    }),
  ).toThrow(/exact users@1/);
  const spec = makeSystemSpec({
    system: makeSystem({
      name: 'directory',
      aggregates: {},
      services: {
        users: { releases: { 1: usersV1 } },
        domains: { releases: { 1: domainsV1 } },
      },
    }),
  });
  const usersOwner = spec.services.users!;
  expect(
    Schema.is(SystemSpecSchema)({
      ...spec,
      services: {
        ...spec.services,
        users: {
          ...usersOwner,
          releases: { 1: { ...usersOwner.releases[1], apiMethods: [] } },
        },
      },
    }),
  ).toBe(false);
});
