import { describe, expect, it } from '@effect/vitest';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { domainsV1 } from './fixtures/service-api-dependencies/domainsV1.ts';
import { domainsWithMissingMethodV1 } from './fixtures/service-api-dependencies/domainsWithMissingMethodV1.ts';
import { lookupUsernameV1 } from './fixtures/service-api-dependencies/lookupUsernameV1.ts';
import { unregisteredUsersV1 } from './fixtures/service-api-dependencies/unregisteredUsersV1.ts';
import {
  findUsername,
  usersV1,
} from './fixtures/service-api-dependencies/usersV1.ts';
import { usersV2 } from './fixtures/service-api-dependencies/usersV2.ts';

const directory = { name: 'directory', aggregates: {} };
const domains = { releases: { 1: domainsV1 } };
const users = { releases: { 1: usersV1, 2: usersV2 } };
const system = makeSystem({ ...directory, services: { users, domains } });
const spec = makeSystemSpec({ system });
const decode = Schema.decodeUnknownSync(SystemSpecSchema);

describe('Service API dependencies', () => {
  it('pins the selected method with Users v2 registered', () => {
    const release = { serviceName: 'domains', serviceVersion: 1 };
    expect(getReleaseDependencies(decode(spec), release)).toEqual([
      {
        caller: 'lookupUsername',
        binding: 'read',
        release: { serviceName: 'users', serviceVersion: 1 },
        method: 'findUsername',
      },
    ]);
  });

  it.effect('calls the selected method on the original release', () =>
    Effect.gen(function* () {
      const request = vi.fn(lookupUsernameV1.external.request);
      const observation = yield* executeExternalRequest({
        address: { serviceName: domainsV1.name },
        external: { ...lookupUsernameV1.external, request },
        payload: {},
        readServiceApi: (alias, release, name, input) => {
          expect(release).toBe(usersV1);
          expect([alias, name, input]).toEqual([
            'directory',
            'findUsername',
            'MORGAN',
          ]);
          return findUsername.execute(
            undefined,
            Schema.decodeUnknownSync(findUsername.input)(input),
          );
        },
      });
      expect(observation).toMatchObject({ _tag: 'Success', success: 'morgan' });
      expect(request).toHaveBeenCalledExactlyOnceWith({
        payload: {},
        serviceApis: { directory: { findUsername: expect.any(Function) } },
      });
    }),
  );

  const required =
    'domains@1.lookupUsername requires registered methods of the exact users@1 release';
  it('refuses an absent Users release', () => {
    expect(() =>
      makeSystem({
        ...directory,
        services: {
          // @ts-expect-error Domains requires Users v1 in this System.
          domains,
        },
      }),
    ).toThrow(required);
  });

  it.each([
    {
      label: 'a lookalike release',
      provider: unregisteredUsersV1,
      caller: domainsV1,
    },
    {
      label: 'an undeclared method',
      provider: usersV1,
      caller: domainsWithMissingMethodV1,
    },
  ])('refuses a dependency with $label', ({ provider, caller }) => {
    const services = {
      users: { releases: { 1: provider } },
      domains: { releases: { 1: caller } },
    };
    expect(() => makeSystem({ ...directory, services })).toThrow(required);
  });

  it.each([
    { methods: [] },
    { methods: ['findUsername', 'findEmail'] },
    { serviceVersion: 3 },
    { serviceName: 'other' },
  ])('refuses a malformed portable selection %j', changed => {
    const invalid = structuredClone(spec);
    const lookup =
      invalid.services.domains!.contractVersions.lookupUsername![1]!;
    const pin = lookup.external!.serviceApis!.directory!;
    Object.assign(pin, changed);
    expect(() => decode(invalid)).toThrow(
      `domains@1.lookupUsername requires declared methods of ${pin.serviceName}@${pin.serviceVersion}`,
    );
  });
});
