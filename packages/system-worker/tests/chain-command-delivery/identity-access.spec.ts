import { expect, it } from '@effect/vitest';
import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import {
  sameSessionIdentity,
  sessionIdentity,
} from '@zerospin/core/identity/sameSessionIdentity';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { makeZerospinError } from '@zerospin/error';
import {
  authorizeAggregateSession,
  decodeAggregateSession,
} from '@zerospin/owner-release-worker/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession';
import {
  decodeSessionAccess,
  evaluateSessionAccess,
} from '@zerospin/owner-release-worker/AggregateVersionRepo/checkSessionAccess/checkSessionAccess';
import { encodeShape, primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import * as TestClock from 'effect/testing/TestClock';
import { afterAll, vi } from 'vitest';

import { actorChainDbConfig } from '../../src/actorVersionHistory/actorChainDbConfig.ts';
import { AggregateActorStorage } from '../../src/AggregateActorChain/AggregateActorStorage.ts';
import { authenticateAggregate } from '../../src/AggregateApi/authenticate/authenticateAggregate/authenticateAggregate.ts';
import { aggregateChainDbConfig } from '../../src/AggregateChain/aggregateChainDbConfig.ts';
import { registerAggregateNodeTx } from '../../src/AggregateChain/registerAggregateNodeTx.ts';
import { genesisDispositionChainHash } from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { aggregateVersionRepoDbConfig } from '../../src/AggregateVersionRepo/aggregateVersionRepoDbConfig.ts';
import { resolveAdmissionGrant } from '../../src/ownerOperations/admissionGrant.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const completeAuthorizationRead = vi.fn(() => Effect.void);
const initialize = vi.fn(() => Effect.void);
const moderator = makeActor({
  definition: defineAggregateActor({ name: 'moderator' }),
  version: 1,
  db: viewerV1.db,
  exposedModels: {},
  session: {
    initialize: {
      command: changeAggregateReservationV1,
      payload: initialize,
    },
  },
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

  accessSchema: Schema.Struct({ limit: Schema.Finite }),
  authorize: Effect.fn('moderator.authorize')(function* (props) {
    const { identity, claims } = props;
    yield* completeAuthorizationRead();
    if (claims.role === 'offline') return yield* makeZerospinError('outage');
    if (claims.role === 'invalid') return { limit: Number.NaN };
    if (identity.organization !== 'red' || claims.role !== 'active') {
      return yield* new ActorAccessDenied();
    }
    return { limit: 1 };
  }),
});
const account = makeAggregate({
  definition: accountAggregate,
  version: 1,
  actors: { moderator },
  models: { agentReservation: agentReservationV1 },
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
  'grants an initializer on its exact release without granting direct execution',
  () =>
    Effect.gen(function* () {
      const systemSpec = makeSystemSpec({ system });
      const { actorName, actorVersion, ...owner } = selection;
      const command = {
        ...owner,
        aggregateId: 'acc_one',
        commandName: changeAggregateReservationV1.commandName,
        contractVersion: changeAggregateReservationV1.version,
        payload: JSON.stringify({
          reservationId: 'arv_test',
          expiresAt: 1000,
          action: 'create',
        }),
      };
      const actor = {
        actorName,
        actorVersion,
        claims: {
          identity: { subject: 'alice', organization: 'red' },
          claims: { role: 'active' },
        },
      };
      const grant = yield* resolveAdmissionGrant({
        systemSpec,
        command: { ...command, ...actor, origin: 'initialization' },
      });
      expect(grant.contract).toMatchObject({
        commandName: changeAggregateReservationV1.commandName,
        version: changeAggregateReservationV1.version,
      });
      for (const denied of [
        { ...command, origin: 'direct' },
        { ...command, ...actor, origin: 'direct' },
        {
          ...command,
          ...actor,
          actorVersion: actorVersion + 1,
          origin: 'initialization',
        },
      ] as const) {
        const error = yield* Effect.flip(
          resolveAdmissionGrant({ systemSpec, command: denied }),
        );
        expect(error.code).toBe('command-admission-grant-invalid');
      }
    }),
);

it.effect(
  'keeps authority separate from private identity and never extends an expired credential',
  () =>
    Effect.gen(function* () {
      const aggregateId = 'acc_one';
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateVersionRepoDbConfig,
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
      const check = (claims: typeof active) =>
        decodeSessionAccess({
          aggregateRelease: account,
          aggregateId,
          subject: { actorName: moderator.name, origin: 'session', claims },
        }).pipe(
          Effect.flatMap(subject => evaluateSessionAccess({ db, subject })),
        );
      const open = {
        sessionName: 'web',
        aggregateSessionLock: {
          aggregateName: account.name,
          aggregateVersion: 1,
          identity: encodeShape(moderator.authentication.identity),
          identityBindings: {},
          sessionName: 'web',
          origin: {
            kind: 'actor' as const,
            actorName: moderator.name,
            actorVersion: moderator.version,
          },
          models: {},
          contracts: {},
        },
      };
      const authorize = (claims: typeof active) =>
        decodeAggregateSession({
          aggregateId,
          aggregateName: account.name,
          aggregateVersion: 1,
          request: { ...open, claims },
        }).pipe(
          Effect.flatMap(session =>
            authorizeAggregateSession({
              session,
              db,
              systemId: 'sys_test',
            }),
          ),
        );
      expect(yield* Effect.exit(authorize(removed))).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-revoked' } }] },
      });
      // Unstorable facts must fail before admission, even when a guard never reads them.
      expect(
        yield* Effect.exit(
          authorize({ ...active, claims: { role: 'invalid' } }),
        ),
      ).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-unavailable' } }] },
      });
      expect(initialize).not.toHaveBeenCalled();
      yield* authorize(active);
      expect(initialize).toHaveBeenCalledTimes(1);
      expect(yield* check(active)).toBe(true);
      expect(yield* check(removed)).toBe(false);
      expect(yield* Effect.exit(check(outage))).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-unavailable' } }] },
      });

      // A policy read can cross the deadline before provisioning starts.
      completeAuthorizationRead.mockReturnValueOnce(TestClock.adjust(5000));
      expect(yield* Effect.exit(authorize(active))).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { code: 'session-access-expired' } }] },
      });
      expect(initialize).toHaveBeenCalledTimes(1);

      // An already expired open cannot even start the policy read.
      completeAuthorizationRead.mockClear();
      expect(yield* Effect.exit(authorize(active))).toMatchObject({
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
      expect(yield* check(active)).toBe(true);
      expect(initialize).toHaveBeenCalledTimes(1);
    }).pipe(Effect.provide(Layer.effectContext(managedRuntime.contextEffect))),
);

it.effect(
  'isolates producers and private outcomes for equal selections and different identities',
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
      expect(active.projection).toEqual({});
      expect(moved.projection).toEqual(active.projection);
      const chain = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      const key = {
        systemId: 'sys_test',
        aggregateId,
        aggregateName: selection.aggregateName,
        actorName: selection.actorName,
        identity: active.identity,
      };
      const sourceKey = { ...key, ...selection };
      const history = new AggregateActorStorage({
        db: yield* makeProvisionedInMemorySqljsDb({
          dbConfig: actorChainDbConfig,
        }),
        key,
        activate: async () => {},
        commitWithRecovery: effect => effect,
        getVersionArchive: () => Effect.die('Unexpected Archive'),
        getCommandArchive: () => Effect.die('Unexpected Archive'),
      });
      yield* history.initializeCheckpoint({
        sourceKey,
        checkpoint: {
          caughtUpThrough: 0,
          dispositionChainHash: genesisDispositionChainHash(),
        },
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
      yield* history.appendExposedCommands({
        sourceKey,
        commands: [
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
              outcome: {
                _tag: 'Success' as const,
                success: { order: 17 },
                finalizedAt: new Date(123),
              },
            },
          },
        ],
      });
      const prefix = { ...producer, throughIndex: 1 };
      expect(
        yield* history.getResolvedThrough({
          ...prefix,
          sourceKey: { ...sourceKey, identity: changed.identity },
        }),
      ).toBe(1);
      expect(
        yield* Effect.flip(
          history.getResolvedThrough({
            ...prefix,
            sourceKey: { ...sourceKey, identity: moved.identity },
          }),
        ),
      ).toMatchObject({ code: 'projection-history-source-mismatch' });
    }).pipe(Effect.provide(Layer.effectContext(managedRuntime.contextEffect))),
);
