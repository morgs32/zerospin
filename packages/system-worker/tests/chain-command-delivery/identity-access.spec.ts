import { expect, it } from '@effect/vitest';
import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import {
  isIdentitySession,
  sameSessionIdentity,
  sessionIdentity,
} from '@zerospin/core/identity/sameSessionIdentity';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeZerospinError } from '@zerospin/error';
import { authorizeAggregateSession } from '@zerospin/owner-release-worker/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession';
import { makeSessionAccessCheck } from '@zerospin/owner-release-worker/AggregateVersionRepo/makeSessionAccessCheck';
import { encodeShape, primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, vi } from 'vitest';

import {
  appendLocalAggregateActorPublications,
  readLocalAggregateResolutionSummary,
} from '../../src/AggregateActorVersionChain/aggregateActorHistoryStorage.ts';
import { authenticateAggregate } from '../../src/AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { registerAggregateNodeTx } from '../../src/AggregateChain/registerAggregateNodeTx.ts';
import { aggregateProjectionIdentity } from '../../src/aggregateProjection/aggregateProjectionIdentity.ts';
import { aggregateSessionChainDbConfig } from '../../src/aggregateSessionChain/aggregateSessionChainDbConfig.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const completeAuthorizationRead = vi.fn(() => Effect.void);
const initialize = vi.fn(() => Effect.void);
const moderator = makeActor({
  definition: defineAggregateActor({ name: 'moderator' }),
  version: 1,
  db: viewerV1.db,
  session: { exposedModels: {}, initialize },
  selections: {},
  contracts: {},
  authentication: {
    identity: makeIdentity({
      subject: primitives.text(),
      organization: primitives.text(),
    }),
    credentialsSchema: Schema.Literals([
      'active',
      'removed',
      'offline',
      'moved',
    ]),
    claimsSchema: Schema.Struct({ role: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({
        identity: {
          subject: 'alice',
          organization: credentials === 'moved' ? 'blue' : 'red',
        },
        claims: { role: credentials },
        expiresAt: 5000,
      }),
  },

  authorize: Effect.fn('moderator.authorize')(function* (props) {
    const { identity, claims } = props;
    yield* completeAuthorizationRead();
    if (claims.role === 'offline') return yield* makeZerospinError('outage');
    if (claims.role === 'invalid') return { limit: Number.NaN };
    if (identity.organization !== 'red' || claims.role !== 'active') {
      return yield* new ActorAccessDenied();
    }
  }),
});
const account = makeAggregate({
  definition: accountAggregate,
  version: 1,
  actors: { moderator },
});
const system = makeSystem({
  name: 'identity-access',
  aggregates: { account: { releases: { 1: account } } },
});
const { managedRuntime } = makeConfig({ system });
afterAll(() => managedRuntime.dispose());

const selection = {
  actorName: moderator.name,
  actorVersion: moderator.version,
  aggregateName: account.name,
  aggregateVersion: account.version,
};

it.effect(
  'keeps authority separate from private identity and never extends an expired credential',
  () =>
    Effect.gen(function* () {
      const aggregateId = 'acc_one';
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateVersionRepoDbConfig,
      });
      const check = makeSessionAccessCheck({
        db,
        aggregateRelease: account,
        aggregateId,
      });
      const [active, removed, outage, moved] = yield* Effect.all([
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'active' },
        }),
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'removed' },
        }),
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'offline' },
        }),
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'moved' },
        }),
      ]);
      expect(sameSessionIdentity(active, removed)).toBe(true);
      expect(sameSessionIdentity(active, moved)).toBe(false);
      const subject = {
        actorName: moderator.name,
        origin: 'session' as const,
        sessionName: 'web',
      };
      const open = {
        systemId: 'sys_test',
        aggregateId,
        aggregateName: account.name,
        aggregateVersion: 1,
        db,
        sessionName: subject.sessionName,
        aggregateSessionLock: {
          aggregateName: account.name,
          aggregateVersion: 1,
          identity: encodeShape(moderator.authentication.identity),
          identityBindings: {},
          sessionName: subject.sessionName,
          origin: {
            kind: 'actor' as const,
            actorName: moderator.name,
            actorVersion: moderator.version,
          },
          models: {},
          contracts: {},
        },
        executeSystemAggregateCommand: () =>
          Effect.die('Unexpected provisioning command'),
      };
      expect(
        yield* Effect.exit(
          authorizeAggregateSession({ ...open, claims: removed }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-revoked' } }] },
      });
      // Unstorable facts must fail before admission, even when a guard never reads them.
      expect(
        yield* Effect.exit(
          authorizeAggregateSession({
            ...open,
            claims: { ...active, claims: { role: 'invalid' } },
          }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-unavailable' } }] },
      });
      expect(initialize).not.toHaveBeenCalled();
      yield* authorizeAggregateSession({ ...open, claims: active });
      expect(initialize).toHaveBeenCalledTimes(1);
      expect(yield* check({ ...subject, claims: active })).toBe(true);
      expect(yield* check({ ...subject, claims: removed })).toBe(false);
      expect(
        yield* Effect.exit(check({ ...subject, claims: outage })),
      ).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-unavailable' } }] },
      });

      // A policy read can cross the deadline before provisioning starts.
      completeAuthorizationRead.mockReturnValueOnce(TestClock.adjust(5000));
      expect(
        yield* Effect.exit(
          authorizeAggregateSession({ ...open, claims: active }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-expired' } }] },
      });
      expect(initialize).toHaveBeenCalledTimes(1);

      // An already expired open cannot even start the policy read.
      completeAuthorizationRead.mockClear();
      expect(
        yield* Effect.exit(
          authorizeAggregateSession({ ...open, claims: active }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-expired' } }] },
      });
      expect(completeAuthorizationRead).not.toHaveBeenCalled();
      expect(initialize).toHaveBeenCalledTimes(1);
      const expired = yield* Effect.exit(
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'active' },
        }),
      );
      expect(expired).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-expired' } }] },
      });
      // An original admitted before expiry keeps the claims it was admitted with.
      expect(yield* check({ ...subject, claims: active })).toBe(true);
      expect(initialize).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(Layer.effectContext(managedRuntime.contextEffect))),
);

it.effect(
  'shares the unfiltered view but isolates producers and their private outcomes by full identity',
  () =>
    Effect.gen(function* () {
      const aggregateId = 'acc_one';
      const [active, changed, moved] = yield* Effect.all([
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'active' },
        }),
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'removed' },
        }),
        authenticateAggregate({
          ...selection,
          request: { aggregateId, credentials: 'moved' },
        }),
      ]);
      expect(aggregateProjectionIdentity(active)).toBe(
        aggregateProjectionIdentity(moved),
      );
      const chain = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      const history = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateSessionChainDbConfig,
      });
      const producer = { nodeId: 'node_alice', sessionName: 'web' };
      const registration = { ...producer, ...selection, create: false };
      yield* registerAggregateNodeTx(chain, {
        ...registration,
        create: true,
        claims: active,
      });
      expect(
        yield* registerAggregateNodeTx(chain, {
          ...registration,
          claims: changed,
        }),
      ).toBe(true);
      expect(
        yield* Effect.exit(
          registerAggregateNodeTx(chain, { ...registration, claims: moved }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [{ error: { code: 'node-admission-identity-mismatch' } }],
        },
      });
      history.transaction(tx =>
        appendLocalAggregateActorPublications(
          tx,
          [
            {
              aggregateIndex: 1,
              dispositionChainHash: 'a'.repeat(64),
              id: 'cmd_one',
              commandName: 'update',
              delta: { upserted: [], deleted: [] },
              commandResolution: {
                ...producer,
                pushIndex: 1,
                claims: sessionIdentity(active),
                failure: null,
              },
            },
          ],
          0,
        ),
      );
      const prefix = { ...producer, throughAggregateIndex: 1 };
      expect(
        readLocalAggregateResolutionSummary(history, {
          ...prefix,
          claims: changed,
        }),
      ).toMatchObject({ count: 1, mismatches: 0 });
      expect(
        readLocalAggregateResolutionSummary(history, {
          ...prefix,
          claims: moved,
        }),
      ).toMatchObject({ count: 1, mismatches: 1 });
    }).pipe(Effect.provide(Layer.effectContext(managedRuntime.contextEffect))),
);

it('keeps V1 application claims out of the identity and expiry protocol', () => {
  const claims = {
    userId: 'alice',
    aggregateId: 'red',
    identity: { subject: 'alice' },
    identityBindings: {},
    expiresAt: 100,
  };
  expect(isIdentitySession(claims)).toBe(false);
  expect(sessionIdentity(claims)).toBe(claims);
  expect(sameSessionIdentity(claims, { ...claims, expiresAt: 200 })).toBe(
    false,
  );
});
