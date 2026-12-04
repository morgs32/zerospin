import { expect, it } from '@effect/vitest';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { defineServiceExternalContract } from '@zerospin/core/contracts/defineServiceExternalContract';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { makeServiceExternalContractRelease } from '@zerospin/core/contracts/make/makeServiceExternalContractRelease';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const users = defineService({ name: 'users' });
const findUsername = {
  input: Schema.String,
  execute: (_db: unknown, id: string) => Effect.succeed(id.toLowerCase()),
};
const usersV1 = makeServiceRelease(users, {
  version: 1,
  models: {},
  api: { findUsername },
});
const usersV2 = makeServiceRelease(users, {
  version: 2,
  models: {},
  rebuildFrom: usersV1,
  api: { findUsername },
});
const domains = defineService({ name: 'domains' });
const completeLookup = makeServiceContractRelease(
  defineServiceContract('completeLookup'),
  { version: 1, payload: {} },
);
const definition = defineServiceExternalContract({
  name: 'lookupUsername',
  version: 1,
  payload: {},
  response: Schema.String,
});
const lookup = makeServiceExternalContractRelease(definition, {
  serviceApis: { users: { release: usersV1, methods: ['findUsername'] } },
  request: ({ serviceApis }) => serviceApis.users.findUsername('MORGAN'),
  onSuccess: { contract: completeLookup, payload: () => ({}) },
  onFailure: { contract: completeLookup, payload: () => ({}) },
});
const domainsV1 = makeServiceRelease(domains, {
  version: 1,
  models: {},
  contracts: { completeLookup },
  external: { lookupUsername: lookup },
});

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
        external: lookup.external,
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
  const badMethod = makeServiceExternalContractRelease(definition, {
    serviceApis: {
      users: {
        release: usersV1,
        // @ts-expect-error Users v1 only declares findUsername.
        methods: ['findEmail'],
      },
    },
    request: () => Effect.succeed(''),
    onSuccess: lookup.external.onSuccess,
    onFailure: lookup.external.onFailure,
  });
  const badDomains = makeServiceRelease(domains, {
    version: 1,
    models: {},
    contracts: { completeLookup },
    external: { lookupUsername: badMethod },
  });
  expect(() =>
    makeSystem({
      name: 'directory',
      aggregates: {},
      services: {
        users: { releases: { 1: usersV1 } },
        domains: { releases: { 1: badDomains } },
      },
    }),
  ).toThrow(/exact users@1/);
  const lookalike = makeServiceRelease(users, {
    version: 1,
    models: {},
    api: { findUsername },
  });
  expect(() =>
    makeSystem({
      name: 'directory',
      aggregates: {},
      services: {
        users: { releases: { 1: lookalike } },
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
