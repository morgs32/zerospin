import { makeActor } from '@zerospin/core/actor/makeActor';
import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
/** Compile only: accepted example calls and intentional misuse never execute. */
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import type { IAggregateActorAuthorization } from '@zerospin/core/aggregateActor/types';
import { type stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import type {
  IAggregateCommandSession,
  IAggregateSession,
} from '@zerospin/core/aggregateSession/types';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type {
  ActorCommandSchema,
  ScheduledAggregateAdmissionSchema,
  ScheduledServiceAdmissionSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import type { IInferContractCommands } from '@zerospin/core/contracts/InferCommands';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import { type RowNotFound } from '@zerospin/core/contracts/RowNotFound';
import type {
  IAggregateCommand,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel, upgradeModel } from '@zerospin/core/models/make/makeModel';
import {
  makeQueryDbVersion,
  type ReadDescription,
} from '@zerospin/core/models/make/makeQueryDbVersion';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { type stageServiceSessionCommand } from '@zerospin/core/serviceSession/stageServiceSessionCommand';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { IServiceSessionReplayRequirements } from '@zerospin/core/sessionExecution/requirements';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import type { ISystem } from '@zerospin/core/system/types';
import type { ISystemApi } from '@zerospin/core/systemApi/ISystemApi';
import type { ISystemHarnessApi } from '@zerospin/core/testing/systemHarness/types';
import type { IApiFailure } from '@zerospin/core/utils/getApi/getApi';
import { primitives } from '@zerospin/shapes';
import type { getNativeSystemApi } from '@zerospin/system-worker/getNativeSystemApi';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { assert, type Equals } from 'tsafe';

import { userAggregateReleaseV1 } from '../../../examples/shopping/src/zerospin/aggregates/user/userAggregateReleaseV1.ts';
import { type catalogSessionDefinition } from '../../../examples/shopping/src/zerospin/catalogSessionDefinition.ts';
import { type marketplaceSessionDefinition } from '../../../examples/shopping/src/zerospin/marketplaceSessionDefinition.ts';
import { playExternalOMoveV1 } from '../../../examples/tic-tac-toe/src/contracts/playExternalOMoveV1.ts';
import { aggregateRelease } from '../../../examples/tic-tac-toe/src/gameAggregateReleaseV1.ts';
import { game } from '../../../examples/tic-tac-toe/src/gameV1.ts';

import { ReceiptDelivery } from './fixtures/receipts/ReceiptDelivery.ts';
import { receiptsServiceReleaseV1 } from './fixtures/receipts/receiptsServiceReleaseV1.ts';
import { receiptV1 } from './fixtures/receipts/receiptV1.ts';
import { sendExternalReceiptV1 } from './fixtures/receipts/sendExternalReceiptV1.ts';
import { lookupUsernameV1 } from './fixtures/service-api-dependencies/lookupUsernameV1.ts';

export {
  continuationCommandExamples,
  continuationExternalExamples,
} from './continuation.typecheck.ts';

class ReleasePolicy extends Context.Service<ReleasePolicy, boolean>()(
  'ReleasePolicy',
) {}

type ICart = { id: `crt_${string}`; items: { quantity: number }[] };

export function ownerReleaseLayerExamples() {
  const publish = makeContract({
    definition: defineAggregateContract('publish'),
    version: 1,
    payload: {},
    guard: () => Effect.asVoid(ReleasePolicy),
    operations: { publish: receiptV1.operations.update },
    program: ({ operations }) =>
      operations.publish({
        resourceId: 'rcp_publication',
        attributes: { deliveryState: 'sent' },
      }),
  });
  const aggregate = defineAggregate({ name: 'publication' });
  const models = { receipt: receiptV1 };
  const aggregateRelease = {
    version: 1,
    models,
    contracts: { publish },
    actors: {},
  };
  // @ts-expect-error The release must provide its command guard's service.
  makeAggregate({ definition: aggregate, ...aggregateRelease });
  makeAggregate({
    definition: aggregate,
    ...aggregateRelease,
    layer: Layer.succeed(ReleasePolicy, true),
  });

  const empty = makeAggregate({
    definition: aggregate,
    version: 1,
    models,
    actors: {},
  });
  // @ts-expect-error A new command requires the missing service on upgrade.
  upgradeAggregate({
    branchFrom: empty,
    version: 2,
    contracts: { publish },
  });
  const withPolicy = upgradeAggregate({
    branchFrom: empty,
    version: 2,
    contracts: { publish },
    layer: Layer.succeed(ReleasePolicy, true),
  });
  upgradeAggregate({ rebuildFrom: withPolicy, version: 3 });

  const user = userAggregateReleaseV1.actors.user;
  const guardedUser = upgradeActor({
    from: user,
    guards: {
      addToCart: ({ payload }) => {
        assert<Equals<typeof payload.quantity, number>>();
        return Effect.void;
      },
      checkout: () => Effect.asVoid(ReleasePolicy),
    },
  });
  upgradeActor({
    from: user,
    // @ts-expect-error The Actor has no grant named checkuot.
    guards: { checkuot: () => Effect.void },
  });
  const guarded = upgradeAggregate({
    branchFrom: userAggregateReleaseV1,
    version: 2,
    actors: { user: guardedUser },
    layer: Layer.succeed(ReleasePolicy, true),
  });
  upgradeAggregate({ branchFrom: guarded, version: 3 });
  // @ts-expect-error The inherited guard still requires ReleasePolicy.
  upgradeAggregate({ branchFrom: guarded, version: 3, layer: Layer.empty });
  upgradeAggregate({
    branchFrom: guarded,
    version: 3,
    actors: {
      user: upgradeActor({ from: guardedUser, guards: { checkout: null } }),
    },
    layer: Layer.empty,
  });

  const receipts = defineService({ name: 'receipts' });
  const serviceRelease = {
    version: 1,
    models: { receipt: receiptV1 },
    external: { sendExternalReceipt: sendExternalReceiptV1 },
  };
  const initial = makeService({
    definition: receipts,
    models: serviceRelease.models,
    version: 1,
  });
  // @ts-expect-error The upgrade must supply its new external request service.
  upgradeService({ rebuildFrom: initial, ...serviceRelease, version: 2 });
  // @ts-expect-error The release must provide its external request service.
  makeService({ definition: receipts, ...serviceRelease });
  makeService({
    definition: receipts,
    ...serviceRelease,
    layer: Layer.succeed(ReceiptDelivery, () =>
      Effect.succeed({ reference: 'receipt' }),
    ),
  });
}

export function actorGrantExamples() {
  const identity = makeIdentity({ userId: primitives.text() });
  const message = makeModel({
    definition: defineModel({ name: 'message', abbreviation: 'msg' }),
    version: 1,
    attributes: { sender: primitives.text() },
    indexes: [],
  });
  const post = makeContract({
    definition: defineAggregateContract('post'),
    version: 3,
    payload: { sender: identity.userId },
    guard: input => {
      // @ts-expect-error Only historical payload adapters receive verified facts.
      void input.history;
      return Effect.void;
    },
    operations: { create: message.operations.create },
    program: input => {
      // @ts-expect-error Ordinary programs operate on the completed payload.
      void input.history;
      return input.operations.create({
        resourceId: 'msg_post',
        attributes: { sender: input.payload.sender },
      });
    },
  });
  const shared = {
    db: makeQueryDbVersion({ models: { message } }),
    selections: {},
    contracts: { post },
  };
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    version: 2,
    ...shared,
    authentication: {
      identity,
      credentialsSchema: Schema.String,
      authenticate: ({ credentials }) =>
        Effect.succeed({ identity: { userId: credentials } }),
    },
    accessSchema: Schema.Struct({ role: Schema.String }),
    authorize: ({ identity }) => Effect.succeed({ role: identity.userId }),
    guards: {
      post: props =>
        Effect.gen(function* () {
          assert<Equals<typeof props.identity.userId, string>>();
          assert<Equals<typeof props.aggregateId, string>>();
          const role = yield* props.access.role;
          assert<Equals<typeof role, string>>();
          // @ts-expect-error Guards only see declared access fields.
          void props.access.unrelated;
          // @ts-expect-error The Actor guard receives no delivery metadata.
          void props.command;
        }),
    },
  });
  assert<
    Equals<
      Effect.Success<ReturnType<typeof member.authorize>>,
      { readonly role: string }
    >
  >();
  const { authentication } = member;
  makeActor({
    definition: defineAggregateActor({ name: 'reader' }),
    version: 1,
    db: member.db,
    selections: {},
    authentication,
    accessSchema: Schema.Struct({ role: Schema.String }),
    // @ts-expect-error The schema requires a string role.
    authorize: () => Effect.succeed({ role: false }),
  });
  makeActor({
    definition: defineAggregateActor({ name: 'reader' }),
    version: 1,
    db: member.db,
    selections: {},
    authentication,
    // @ts-expect-error A void-only policy cannot return private facts.
    authorize: () => Effect.succeed({ role: 'reader' }),
  });
  upgradeActor({
    from: member,
    up: {
      // @ts-expect-error An Actor identity adapter must return its record synchronously.
      identity: identity => Effect.succeed(identity),
      // @ts-expect-error An Actor access adapter must return its record synchronously.
      access: async access => access,
    },
  });
  upgradeContract({
    from: post,
    version: 4,
    up: props => {
      const { payload } = props;
      if (props.identity !== undefined) {
        assert<
          Equals<typeof props.identity, Readonly<Record<string, unknown>>>
        >();
      }
      // @ts-expect-error Payload adapters receive no historical credential access.
      void props.history;
      return payload;
    },
  });
  upgradeActor({
    from: member,
    // @ts-expect-error The inherited schema requires role even with a replacement guard.
    authorize: () => Effect.succeed({ unrelated: true }),
    guards: { post: () => Effect.void },
  });
  const changedAccess = {
    from: member,
    accessSchema: Schema.Struct({ unrelated: Schema.Boolean }),
    authorize: () => Effect.succeed({ unrelated: true }),
    up: { access: () => ({ unrelated: Unrecorded }) as const },
    down: { access: () => ({ role: Unrecorded }) as const },
  };
  upgradeActor({ ...changedAccess, guards: { post: () => Effect.void } });
  // @ts-expect-error The inherited guard still reads access.role.
  upgradeActor(changedAccess);
  upgradeActor({
    from: member,
    // @ts-expect-error Execution facts must be serializable even when no guard reads them.
    accessSchema: Schema.Struct({ permissions: Schema.BigInt }),
    // @ts-expect-error A bigint field cannot be recorded in private JSON access.
    authorize: () => Effect.succeed({ permissions: 1n }),
    guards: { post: () => Effect.void },
  });
  const readReceipt = makeContract({
    definition: defineAggregateContract('readReceipt'),
    version: 1,
    payload: {},
    models: { receipt: { model: receiptV1, fields: ['recipient'] } },
  });
  const createReceipt = makeContract({
    definition: defineServiceContract('createReceipt'),
    version: 1,
    payload: {},
    operations: { create: receiptV1.operations.create },
  });
  upgradeActor({
    from: member,
    // @ts-expect-error An upgraded Actor cannot read a model outside its query database.
    contracts: { readReceipt },
  });
  makeActor({
    definition: defineServiceActor({ name: 'maker' }),
    version: 1,
    db: shared.db,
    selections: {},
    authentication: member.authentication,
    // @ts-expect-error The Service mutation requires the exact model.
    contracts: { createReceipt },
  });
  makeActor({
    // @ts-expect-error A trusted release must not declare a synthetic Actor.
    definition: defineServiceActor({ name: 'system' }),
    version: 1,
    db: shared.db,
    selections: {},
    authentication: member.authentication,
  });
  const withdrawn = upgradeActor({
    from: member,
    contracts: { post: null },
  });
  // @ts-expect-error A withdrawn grant is no longer active.
  void withdrawn.contracts.post;
  // @ts-expect-error An Actor has no deprecation declaration.
  void withdrawn.deprecated;
  upgradeActor({
    from: member,
    // @ts-expect-error Actor grant withdrawal uses a null patch.
    deprecated: { contracts: { post } },
  });
}

export function historicalActorAdapterExamples() {
  const identity = makeIdentity({
    userId: primitives.text(),
    organization: primitives.enum({ values: ['red', 'blue'] }),
  });
  const authentication = {
    identity,
    credentialsSchema: Schema.String,
    authenticate: () => Effect.die('compile only'),
  };
  const accessSchema = Schema.Struct({
    role: Schema.Literals(['admin', 'member']),
  });
  const authorize = () => Effect.succeed({ role: 'member' } as const);
  const member = makeActor({
    definition: defineAggregateActor({ name: 'historicalMember' }),
    version: 1,
    db: makeQueryDbVersion({ models: { receipt: receiptV1 } }),
    selections: {},
    authentication,
    accessSchema,
    authorize,
  });
  upgradeActor({ from: member });

  const added = {
    from: member,
    authentication: {
      ...authentication,
      identity: makeIdentity({ ...identity, region: primitives.text() }),
    },
    accessSchema: Schema.Struct({
      ...accessSchema.fields,
      department: Schema.String,
    }),
    authorize: () =>
      Effect.succeed({ role: 'member', department: 'moderation' } as const),
  };
  // @ts-expect-error Both added fields require an up adapter.
  upgradeActor(added);
  upgradeActor({
    ...added,
    // @ts-expect-error An identity adapter cannot also satisfy the access direction.
    up: { identity: identity => ({ ...identity, region: Unrecorded }) },
  });
  upgradeActor({
    ...added,
    // @ts-expect-error An access adapter cannot also satisfy the identity direction.
    up: { access: access => ({ ...access, department: Unrecorded }) },
  });
  const extended = upgradeActor({
    ...added,
    up: {
      identity: identity => {
        assert<
          Equals<
            typeof identity.organization,
            'red' | 'blue' | typeof Unrecorded
          >
        >();
        // @ts-expect-error Identity conversion has no access record.
        void identity.role;
        return { ...identity, region: Unrecorded };
      },
      access: access => {
        assert<
          Equals<typeof access.role, 'admin' | 'member' | typeof Unrecorded>
        >();
        // @ts-expect-error Access conversion has no identity record.
        void access.userId;
        return { ...access, department: Unrecorded };
      },
    },
  });

  const removed = { from: extended, authentication, accessSchema, authorize };
  // @ts-expect-error Both removed fields require a down adapter.
  upgradeActor(removed);
  upgradeActor({
    ...removed,
    down: {
      identity: identity => ({ ...identity, region: Unrecorded }),
      access: access => ({ ...access, department: Unrecorded }),
    },
  });

  const widened = {
    from: member,
    authentication: {
      ...authentication,
      identity: makeIdentity({
        ...identity,
        organization: primitives.enum({ values: ['red', 'blue', 'green'] }),
      }),
    },
    accessSchema: Schema.Struct({
      role: Schema.Literals(['admin', 'member', 'reviewer']),
    }),
    authorize,
  };
  // @ts-expect-error Both widened literal unions require a down adapter.
  upgradeActor(widened);
  upgradeActor({
    ...widened,
    down: {
      identity: identity => ({
        ...identity,
        organization:
          identity.organization === 'green'
            ? Unrecorded
            : identity.organization,
      }),
      access: ({ role }) => ({ role: role === 'reviewer' ? Unrecorded : role }),
    },
  });

  const renamed = {
    from: member,
    authentication: {
      ...authentication,
      identity: makeIdentity({
        userId: identity.userId,
        team: identity.organization,
      }),
    },
    accessSchema: Schema.Struct({ level: accessSchema.fields.role }),
    authorize: () => Effect.succeed({ level: 'member' } as const),
  };
  upgradeActor({
    ...renamed,
    up: {
      identity: ({ userId, organization }) => ({ userId, team: organization }),
      access: ({ role }) => ({ level: role }),
    },
    down: {
      identity: ({ userId, team }) => ({ userId, organization: team }),
      access: ({ level }) => ({ role: level }),
    },
  });
}

export function serviceActorAuthorizationExamples() {
  const { models } = userAggregateReleaseV1;
  const read = makeContract({
    definition: defineServiceContract('read'),
    version: 1,
    payload: { key: primitives.text() },
    operations: { acknowledge: models.cartItem.operations.delete },
    program: ({ operations }) =>
      operations.acknowledge({ resourceId: 'cit_acknowledged' }),
  });
  const actor = makeActor({
    definition: defineServiceActor({ name: 'reader' }),
    version: 1,
    db: makeQueryDbVersion({ models: { cartItem: models.cartItem } }),
    exposedModels: {},
    session: {},
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.Struct({ token: Schema.String }),
      authenticate: ({ credentials }) => {
        assert<Equals<typeof credentials.token, string>>();
        return Effect.succeed({
          identity: { userId: 'reader' },
        });
      },
    },
    contracts: { read },
    selections: {},
    authorize: props => {
      const { db, identity } = props;
      assert<Equals<typeof identity.userId, string>>();
      // @ts-expect-error Actor authorization receives verified identity.
      void props.claims;
      // @ts-expect-error The Actor only declares cartItem.
      db.findMany(models.cart);
      return Effect.void;
    },
    guards: {
      read: ({ payload }) =>
        Effect.gen(function* () {
          assert<Equals<typeof payload.key, string>>();
          yield* ReleasePolicy;
        }),
    },
  });
  assert<Equals<typeof actor.claimsSchema.Type.identity.userId, string>>();
  upgradeActor({
    from: actor,
    up: {
      // @ts-expect-error Even an empty access record must be returned synchronously.
      access: async () => ({}),
    },
  });
  upgradeActor({
    from: actor,
    up: {
      // @ts-expect-error An Effect cannot stand in for an empty access record.
      access: () => Effect.succeed({}),
    },
  });
  const withAccess = upgradeActor({
    from: actor,
    accessSchema: Schema.Struct({
      canRead: Schema.Boolean,
      department: Schema.optionalKey(Schema.String),
    }),
    up: { access: () => ({ canRead: Unrecorded }) as const },
    authorize: props => {
      return Effect.succeed({ canRead: props.identity.userId === 'reader' });
    },
    guards: {
      read: props => {
        const { access } = props;
        assert<Equals<typeof access.canRead, Effect.Effect<boolean>>>();
        assert<
          Equals<typeof access.department, Effect.Effect<string | undefined>>
        >();
        return Effect.void;
      },
    },
  });
  assert<
    Equals<
      typeof withAccess.accessSchema.Type,
      { readonly canRead: boolean; readonly department?: string }
    >
  >();
  // @ts-expect-error The inherited guard receives an Effect for the optional department.
  upgradeActor({
    from: withAccess,
    accessSchema: Schema.Struct({ canRead: Schema.Boolean }),
  });
  upgradeActor({
    from: withAccess,
    // @ts-expect-error The Service policy must return a boolean.
    authorize: () => Effect.succeed({ canRead: 'yes' }),
  });
  upgradeActor({
    from: actor,
    // @ts-expect-error Private facts need a declared schema.
    authorize: () => Effect.succeed({ canRead: true }),
  });
  const serviceWithoutUser = () => Effect.succeed({ department: 'books' });
  // @ts-expect-error Every connected Service Actor authenticates a user.
  serviceWithoutUser satisfies typeof actor.authentication.authenticate;
  const aggregateWithoutOwner = () => Effect.succeed({ identity: {} });
  // @ts-expect-error Aggregate authentication must supply the declared identity.
  aggregateWithoutOwner satisfies typeof userAggregateReleaseV1.actors.user.authentication.authenticate;
  // @ts-expect-error A Service guard can only name a granted command.
  upgradeActor({ from: actor, guards: { missing: () => Effect.void } });
  const reader = upgradeActor({
    from: actor,
    version: 2,
    authorize: () => Effect.void,
  });
  assert<
    Equals<typeof reader.claimsSchema.Type, typeof actor.claimsSchema.Type>
  >();
  const changedLogin = upgradeActor({
    from: reader,
    version: 3,
    guards: { read: () => Effect.void },
    authorize: () => Effect.void,
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.String,
      authenticate: ({ credentials }) =>
        Effect.succeed({ identity: { userId: credentials } }),
    },
  });
  assert<
    Equals<
      keyof typeof changedLogin.claimsSchema.Type,
      'identity' | 'expiresAt'
    >
  >();
  const service = defineService({ name: 'library' });
  const layer = Layer.succeed(ReleasePolicy, true);
  makeService({
    definition: service,
    version: 1,
    models,
    actors: { reader: actor },
    layer,
  });
  const releaseProps = { version: 2, models, actors: { reader } };
  // @ts-expect-error An inherited guard still needs its service on the release Layer.
  makeService({ definition: service, ...releaseProps });
  makeService({ definition: service, ...releaseProps, layer });

  const replaced = upgradeActor({
    from: reader,
    version: 3,
    guards: { read: () => Effect.void },
  });
  makeService({
    definition: service,
    version: 3,
    models,
    actors: { reader: replaced },
  });
}

export function projectedContractReadExamples() {
  const readFullGame = (db: IContractReadDb<{ game: typeof game }>) =>
    db.findFirst(game);
  const nextGame = upgradeModel({
    from: game,
    version: 2,
    attributes: { extra: primitives.text() },
  });
  const readEitherGame = (
    db: Omit<IContractReadDb<{ game: typeof game }>, 'models'> & {
      models: {
        game: Pick<typeof game | typeof nextGame, 'modelName' | 'table'>;
      };
    },
  ) => db.findFirst(db.models.game, { where: { id: { eq: 'gam_one' } } });
  makeContract({
    definition: defineAggregateContract('fullGameHelper'),
    version: 1,
    payload: {},
    models: {
      game: {
        model: game,
        fields: ['createdAt', 'updatedAt', 'board', 'computerMoveFailure'],
      },
    },
    guard: Effect.fn(function* ({ db }) {
      yield* readFullGame(db);
      yield* readEitherGame(db);
    }),
  });
  makeContract({
    definition: defineAggregateContract('projectedGame'),
    version: 1,
    payload: {},
    models: { game: { model: game, fields: ['board'] } },
    guard: Effect.fn(function* ({ db }) {
      // @ts-expect-error The helper requires fields this contract did not project.
      yield* readFullGame(db);
      const row = yield* db.findFirst(game);
      if (row !== undefined) {
        assert<Equals<typeof row.board, string>>();
        // @ts-expect-error Undeclared fields are not returned by projected reads.
        void row.computerMoveFailure;
      }
      yield* db.findFirst(game, {
        // @ts-expect-error Filters cannot use an undeclared field.
        where: { computerMoveFailure: { isNull: true } },
      });
    }),
  });
  makeContract({
    definition: defineAggregateContract('invalidProjection'),
    version: 1,
    payload: {},
    // @ts-expect-error Projection fields must exist on the source model.
    models: { game: { model: game, fields: ['missing'] } },
  });
}

export function authorizationExamples(
  props: Parameters<IAggregateActorAuthorization>[0],
) {
  // @ts-expect-error Authorization cannot provision commands.
  void props.executeCommand;
  // @ts-expect-error Authorization is independent of Session names.
  void props.sessionName;
}

export function explicitReleaseGrantExamples(api: ISystemHarnessApi) {
  const sendMessage = makeContract({
    definition: defineAggregateContract('sendMessage'),
    version: 1,
    payload: {},
    operations: { send: receiptV1.operations.update },
    program: ({ operations }) =>
      operations.send({
        resourceId: 'rcp_message',
        attributes: { deliveryState: 'sent' },
      }),
  });
  const sendNotice = makeContract({
    definition: defineServiceContract('sendMessage'),
    version: 1,
    payload: {},
    operations: { send: receiptV1.operations.update },
    program: ({ operations }) =>
      operations.send({
        resourceId: 'rcp_message',
        attributes: { deliveryState: 'sent' },
      }),
  });
  const models = { receipt: receiptV1 };
  const db = makeQueryDbVersion({ models });
  const authentication = {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.String,
    authenticate: () => Effect.die('unused'),
  };
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    version: 1,
    db,
    selections: {},
    authentication,
    contracts: { sendMessage },
  });
  const operator = makeActor({
    definition: defineServiceActor({ name: 'operator' }),
    version: 1,
    db,
    selections: {},
    authentication,
    contracts: { sendMessage: sendNotice },
  });
  const team = makeAggregate({
    definition: defineAggregate({ name: 'team' }),
    version: 1,
    models,
    contracts: { sendMessage },
    actors: { member },
  });
  const directory = makeService({
    definition: defineService({ name: 'directory' }),
    version: 1,
    models,
    contracts: { sendMessage: sendNotice },
    actors: { operator },
  });
  const teamV2 = upgradeAggregate({ branchFrom: team, version: 2 });
  const directoryV2 = upgradeService({ rebuildFrom: directory, version: 2 });
  const teamV3 = upgradeAggregate({
    branchFrom: teamV2,
    version: 3,
    contracts: { sendMessage: null },
  });
  const directoryV3 = upgradeService({
    rebuildFrom: directoryV2,
    version: 3,
    contracts: { sendMessage: null },
  });
  const teamV4 = upgradeAggregate({ branchFrom: teamV3, version: 4 });
  const directoryV4 = upgradeService({ rebuildFrom: directoryV3, version: 4 });
  assert<Equals<typeof teamV2.contracts.sendMessage, typeof sendMessage>>();
  assert<Equals<typeof directoryV2.contracts.sendMessage, typeof sendNotice>>();
  assert<Equals<keyof typeof teamV4.contracts, never>>();
  assert<Equals<keyof typeof directoryV4.contracts, never>>();
  assert<
    Equals<
      typeof teamV4.actors.member.contracts.sendMessage,
      typeof sendMessage
    >
  >();
  assert<
    Equals<
      typeof directoryV4.actors.operator.contracts.sendMessage,
      typeof sendNotice
    >
  >();
  api.getAggregateApi(teamV2, 'red').sendMessage({});
  api.getServiceApi(directoryV2).sendMessage({});
  // @ts-expect-error The retained Member grant does not grant trusted execution.
  api.getAggregateApi(teamV4, 'red').sendMessage({});
  // @ts-expect-error The retained Operator grant does not grant trusted execution.
  api.getServiceApi(directoryV4).sendMessage({});
  const reserved = makeContract({
    definition: defineAggregateContract('queries'),
    version: 1,
    payload: {},
  });
  makeAggregate({
    definition: team.definition,
    version: 1,
    actors: {},
    // @ts-expect-error Addressed queries have their own namespace.
    contracts: { queries: reserved },
  });
}

export function acceptedOperationExamples() {
  const move = aggregateRelease.external.playExternalOMove;
  const { sendExternalReceipt } = receiptsServiceReleaseV1.external;
  move.external.definition.externalOperation.make({
    payload: { id: 'gam_one', board: 'X........' },
  });
  userAggregateReleaseV1.extensions.checkout.operations.placeOrder.make({
    payload: {
      userId: 'user_one',
      cartId: 'crt_one',
      submissionId: 'csb_one',
      items: [{ cartItemId: 'cit_one', productId: 'prd_one', quantity: 1 }],
      promotion: null,
      maximumTotal: 2001,
    },
  });
  sendExternalReceipt.external.definition.externalOperation.make({
    payload: { receiptId: 'rcp_one', recipient: 'reader@example.com' },
  });
}

export function rejectedExternalContractExamples() {
  const move = playExternalOMoveV1.external;
  const receipt = sendExternalReceiptV1.external;
  type IServiceRequest = Parameters<typeof receipt.request>[0];
  assert<Equals<keyof IServiceRequest, 'payload' | 'serviceApis'>>();
  const lookup = lookupUsernameV1.external;
  type ILookupRequest = Parameters<typeof lookup.request>[0];
  makeExternalContract({
    ...lookup,
    // @ts-expect-error Service requests cannot require an Aggregate ID.
    request: (input: ILookupRequest & { aggregateId: string }) =>
      Effect.succeed(input.aggregateId.toUpperCase()),
  });
  makeExternalContract({
    ...move,
    // @ts-expect-error External implementations cannot declare Actor claims.
    claims: Schema.Struct({ userId: Schema.String }),
  });
  makeExternalContract({
    ...receipt,
    // @ts-expect-error A continuation must continue the exact external definition.
    continuation: lookup.continuation,
  });

  const playO = move.definition.externalOperation;
  const sendReceipt = receipt.definition.externalOperation;
  // @ts-expect-error A computer move requires its declared board payload.
  playO.make({ payload: { id: 'gam_one', square: 4 } });
  playO.make({
    payload: { id: 'gam_one', board: 'X........' },
    // @ts-expect-error A move cannot choose another Aggregate instance.
    aggregateId: 'game_other',
  });
  sendReceipt.make({
    payload: { receiptId: 'rcp_one', recipient: 'reader@example.com' },
    // @ts-expect-error Receipt delivery cannot choose another Service.
    serviceName: 'otherReceipts',
  });
  makeContract({
    definition: defineAggregateContract('wrongService'),
    version: 1,
    payload: {},
    // @ts-expect-error Aggregate programs cannot record Service external operations.
    operations: { sendReceipt },
  });
  makeContract({
    definition: defineServiceContract('wrongAggregate'),
    version: 1,
    payload: {},
    // @ts-expect-error Service programs cannot record Aggregate external operations.
    operations: { playO },
  });
}

/** Numeric declarations retain their literal identities through registry composition. */
export function integerVersionExamples() {
  const contract = makeContract({
    definition: defineAggregateContract('integerRevision'),
    version: 2,
    payload: {},
  });
  assert<Equals<typeof contract.version, 2>>();
  const name = 'revisions';
  const games = { releases: { 1: aggregateRelease } };
  const receipts = { releases: { 1: receiptsServiceReleaseV1 } };
  const aggregates = { game: games };
  const system = makeSystem({ name, aggregates, services: { receipts } });
  assert<Equals<(typeof system.aggregates.game.releases)[1]['version'], 1>>();
  assert<Equals<(typeof system.services.receipts.releases)[1]['version'], 1>>();

  makeContract({
    definition: defineAggregateContract('stringRevision'),
    // @ts-expect-error Authored revisions are numbers.
    version: '1',
    payload: {},
  });
  // @ts-expect-error Aggregate registries contain only releases and the schedule dispatcher.
  makeSystem({ name, aggregates: { game: { ...games, canonical: 1 } } });
  makeSystem({
    name,
    aggregates,
    // @ts-expect-error Service registries contain only releases and the schedule dispatcher.
    services: { receipts: { ...receipts, canonical: 2 } },
  });
  makeSystem({
    name,
    // @ts-expect-error Aggregate registry keys must equal the release version.
    aggregates: { game: { releases: { 2: aggregateRelease } } },
  });
  makeSystem({
    name,
    aggregates,
    // @ts-expect-error Service registry keys must equal the release version.
    services: { receipts: { releases: { 2: receiptsServiceReleaseV1 } } },
  });
  makeSystem({
    name,
    // @ts-expect-error Authored Aggregate registry keys use numeric literals.
    aggregates: { game: { releases: { '1': aggregateRelease } } },
  });
  makeSystem({
    name,
    aggregates,
    // @ts-expect-error Authored Service registry keys use numeric literals.
    services: { receipts: { releases: { '1': receiptsServiceReleaseV1 } } },
  });
  // @ts-expect-error The Aggregate registry name must match its release.
  makeSystem({ name, aggregates: { other: games } });
  // @ts-expect-error The Service registry name must match its release.
  makeSystem({ name, aggregates, services: { other: receipts } });
}

/** Administrative reads preserve the selected rows and the public API error channel. */
export function typedReadExamples(api: ISystemApi) {
  assert<Equals<ReturnType<typeof getNativeSystemApi>, ISystemApi>>();
  assert<
    Equals<
      Pick<ISystemHarnessApi, 'executeAggregateQuery' | 'executeServiceQuery'>,
      Pick<ISystemApi, 'executeAggregateQuery' | 'executeServiceQuery'>
    >
  >();
  const db = makeQueryDbVersion({ models: receiptsServiceReleaseV1.models });
  const service = { serviceName: 'receipts', serviceVersion: 1 };
  const actorFilter = db.findMany(receiptV1, {
    where: { id: { eq: 'rcp_one', ilike: '%' } },
  });
  // @ts-expect-error The projection overload cannot send an unsupported SQLite operator.
  api.executeServiceQuery({ ...service, query: actorFilter });
  const selected = api.executeServiceQuery({
    ...service,
    query: db.findFirst(receiptV1, {
      columns: { id: true, createdAt: true },
    }),
  });
  type IReceipt = { id: `rcp_${string}`; createdAt: Date };
  assert<
    Equals<typeof selected, Effect.Effect<IReceipt | undefined, IApiFailure>>
  >();
  const gameDb = makeQueryDbVersion({ models: aggregateRelease.models });
  const selectedGame = api.executeAggregateQuery({
    aggregateName: 'game',
    aggregateVersion: 1,
    aggregateId: 'game_one',
    query: gameDb.findFirst(game, { columns: { board: true } }),
  });
  assert<
    Equals<
      typeof selectedGame,
      Effect.Effect<{ board: string } | undefined, IApiFailure>
    >
  >();
  // @ts-expect-error Administrative reads require a selection instead of a named callback.
  api.executeServiceQuery({ ...service, queryName: 'legacy', params: {} });
  makeService({
    definition: { name: 'legacy-reads' },
    version: 1,
    models: {},

    // @ts-expect-error Service releases no longer declare named query callbacks.
    queries: {},
  });
}

/** Model metadata belongs to complete envelopes, not root or related SQL rows. */
export function storedModelQueryExamples(
  db: IContractReadDb<typeof userAggregateReleaseV1.models>,
) {
  const cart = userAggregateReleaseV1.models.cart;
  const options = {
    columns: { id: true },
    where: { items: { quantity: { gt: 0 } } },
    with: { items: { columns: { quantity: true } } },
  } as const;
  const first = db.findFirst(cart, options);
  const required = db.findFirstOrThrow(cart, options);
  const many = db.findMany(cart, options);
  assert<Equals<typeof first, Effect.Effect<ICart | undefined>>>();
  assert<
    Equals<typeof required, Effect.Effect<ICart, typeof RowNotFound.Type>>
  >();
  assert<Equals<typeof many, Effect.Effect<ICart[]>>>();
  // @ts-expect-error Model names are not stored query columns.
  db.findFirst(cart, { columns: { modelName: true } });
  // @ts-expect-error Model versions are not stored filter fields.
  db.findFirst(cart, { where: { version: { eq: 1 } } });
  // @ts-expect-error Model identity cannot order stored rows.
  db.findFirst(cart, { orderBy: { modelName: 'asc' } });
  // @ts-expect-error Related rows also omit model versions.
  db.findFirst(cart, { with: { items: { columns: { version: true } } } });
  // @ts-expect-error Related filters cannot name resource-envelope metadata.
  db.findFirst(cart, { where: { items: { modelName: { eq: 'cartItem' } } } });
  // @ts-expect-error Related ordering also uses stored columns only.
  db.findFirst(cart, { with: { items: { orderBy: { version: 'desc' } } } });

  const reads = makeQueryDbVersion({ models: userAggregateReleaseV1.models });
  const selection = reads.findMany(cart, options);
  assert<Equals<typeof selection, ReadDescription<ICart[]>>>();
  // Read descriptions have no execution or mutation methods.
  assert<
    Equals<keyof typeof selection & string, 'model' | 'mode' | 'options'>
  >();
  reads.findFirst(cart, {
    // @ts-expect-error Field boolean operators retain the portable comparison grammar.
    where: { id: { NOT: { OR: [{ eq: 'crt_one', notIlike: '%' }] } } },
  });
  reads.findFirst(cart, {
    // @ts-expect-error A filter-only relation also excludes array operators.
    where: { items: { quantity: { AND: [{ gt: 1, arrayContains: [2] }] } } },
  });
  type ICartRow = typeof cart.table.codec.Type;
  const firstRow = reads.findFirst(cart);
  assert<Equals<typeof firstRow, ReadDescription<ICartRow | undefined>>>();
  const rows = reads.findMany(cart, { limit: 1 });
  assert<
    Equals<typeof rows, ReadDescription<ICartRow[], typeof cart, 'many'>>
  >();
  reads.findMany(cart, {
    columns: { id: true },
    with: { items: { columns: { id: true }, orderBy: { quantity: 'desc' } } },
  });
  // @ts-expect-error Portable reads do not expose model metadata.
  reads.findMany(cart, { columns: { modelName: true } });
  // @ts-expect-error Portable filters use physical model fields.
  reads.findMany(cart, { where: { version: { eq: 1 } } });
  // @ts-expect-error Portable ordering excludes model identity.
  reads.findMany(cart, { orderBy: { modelName: 'asc' } });
  // @ts-expect-error Portable related rows have no version column.
  reads.findMany(cart, { with: { items: { columns: { version: true } } } });
  // @ts-expect-error Portable related filters exclude model identity.
  reads.findMany(cart, { where: { items: { modelName: { eq: 'cartItem' } } } });
  // @ts-expect-error Portable related ordering excludes metadata.
  reads.findMany(cart, { with: { items: { orderBy: { version: 'desc' } } } });
}

/** The selected System grant owns command names and payload inference. */
export function systemGrantExecutionExamples(api: ISystemApi) {
  type ICatalog = typeof catalogSessionDefinition;
  type IMarketplace = typeof marketplaceSessionDefinition;
  assert<Equals<keyof ICatalog['contracts'], never>>();
  assert<
    Equals<keyof IMarketplace['contracts'], 'retryCheckout' | 'retryPayment'>
  >();
  assert<Equals<IServiceSessionReplayRequirements<ICatalog>, never>>();
  assert<Equals<IServiceSessionReplayRequirements<IMarketplace>, never>>();

  const receipts = receiptsServiceReleaseV1;
  assert<Equals<keyof typeof receipts.contracts, 'requestReceipt'>>();
  assert<Equals<keyof typeof receipts.external, 'sendExternalReceipt'>>();
  // @ts-expect-error Only the exact external request can issue its continuation.
  void receipts.contracts.recordReceiptDelivery;
  const request = {
    contractName: 'requestReceipt',
    payload: { receiptId: 'rcp_one', recipient: 'reader@example.com' },
  } as const;
  const delivery = api.executeServiceCommand(receipts, request);
  assert<Equals<Effect.Success<typeof delivery>, ICommandOutcome>>();
  // @ts-expect-error ServiceChain allocates direct System IDs.
  api.executeServiceCommand(receipts, { ...request, id: 'cmd_caller' });
  // @ts-expect-error A Service command cannot select an Aggregate instance.
  api.executeServiceCommand(receipts, { ...request, aggregateId: 'usr_one' });
  api.executeServiceCommand(receipts, {
    ...request,
    // @ts-expect-error Payload is inferred from the selected System grant.
    payload: { ...request.payload, recipient: 123 },
  });
  api.executeServiceCommand(receipts, {
    ...request,
    // @ts-expect-error External registration never grants System execution.
    contractName: 'sendExternalReceipt',
  });
  api.executeServiceCommand(receipts, {
    ...request,
    // @ts-expect-error Private continuations have no System grant.
    contractName: 'recordReceiptDelivery',
  });
  const receiptGrant = receipts.contracts.requestReceipt;
  // @ts-expect-error Completed grant maps are readonly.
  receipts.contracts.requestReceipt = receiptGrant;

  const user = userAggregateReleaseV1;
  assert<
    Equals<keyof typeof user.contracts, 'addToCart' | 'addReleaseCartItem'>
  >();
  const cartInput = {
    aggregateId: 'usr_one',
    contractName: 'addToCart',
    payload: {
      newCartId: 'crt_one',
      newCartItemId: 'cit_one',
      product: { id: 'prd_one', name: 'Coffee Mug', price: 1400 },
      quantity: 1,
    },
  } as const;
  const added = api.executeSystemAggregateCommand(user, cartInput);
  assert<Equals<Effect.Success<typeof added>, ICommandOutcome>>();
  assert<Equals<keyof ICommandOutcome, '_tag' | 'finalizedAt'>>();
  // @ts-expect-error AggregateChain allocates direct System IDs.
  api.executeSystemAggregateCommand(user, { ...cartInput, id: 'cmd_caller' });
  api.executeSystemAggregateCommand(user, {
    aggregateId: cartInput.aggregateId,
    contractName: 'addReleaseCartItem',
    // @ts-expect-error The second grant requires its own cart and item IDs.
    payload: cartInput.payload,
  });
  api.executeSystemAggregateCommand(user, {
    ...cartInput,
    // @ts-expect-error An Actor grant alone does not grant System execution.
    contractName: 'removeFromCart',
  });
  api.executeSystemAggregateCommand(user, {
    ...cartInput,
    // @ts-expect-error Registering an ordinary contract alone does not grant System execution.
    contractName: 'createTrackingLabel',
  });
}

/** Flat command variants preserve required submission fields. */
export function flatCommandVariantExamples(
  command: IAggregateCommand,
  serviceCommand: IServiceCommand,
) {
  if (command.origin === 'session') {
    assert<Equals<typeof command.nodeId, string>>();
    assert<Equals<typeof command.sessionName, string>>();
    assert<Equals<typeof command.sessionId, `sesn_${string}`>>();
    assert<Equals<typeof command.sessionIndex, number>>();
    assert<Equals<typeof command.pushIndex, number>>();
  }
  if (serviceCommand.origin === 'direct') {
    // @ts-expect-error Direct commands do not have an originating Node submission.
    void serviceCommand.nodeId;
    if ('actorName' in serviceCommand) {
      assert<Equals<typeof serviceCommand.actorVersion, number>>();
      void serviceCommand.claims.identity;
    } else {
      // @ts-expect-error Trusted direct commands carry no Actor claims.
      void serviceCommand.claims;
      // @ts-expect-error Trusted direct commands carry no synthetic Actor.
      void serviceCommand.actorName;
    }
  }
  const actorInput = {
    id: 'cmd_actor' as const,
    commandName: 'create',
    contractVersion: 1,
    payload: {},
    aggregateId: 'account_one',
    aggregateName: 'account',
    aggregateVersion: 1,
    origin: 'session' as const,
    actorName: 'web',
    actorVersion: 1,
  };
  // @ts-expect-error External requests cannot be invoked as ordinary commands.
  'external' satisfies IAggregateCommand['origin'];
  // @ts-expect-error Session commands require the complete Node tuple.
  actorInput satisfies IAggregateCommand;
  const partial = { ...actorInput, nodeId: 'node_partial' };
  // @ts-expect-error Session commands cannot omit part of the Node tuple.
  partial satisfies typeof ActorCommandSchema.Type;
}

/** Public synchronous staging exposes submission coordinates before Node allocation. */
export function stagingIdentityExamples(
  aggregate: ReturnType<typeof stageAggregateSessionCommand>,
  service: ReturnType<typeof stageServiceSessionCommand>,
) {
  if (aggregate._tag === 'Success') {
    assert<Equals<typeof aggregate.success.sessionIndex, number>>();
    // @ts-expect-error AggregateChain assigns the canonical ID on first admission.
    void aggregate.success.id;
  }
  if (service._tag === 'Success') {
    assert<Equals<typeof service.success.sessionIndex, number>>();
    // @ts-expect-error ServiceChain assigns the canonical ID on first admission.
    void service.success.id;
  }
}

/** A contract-only view accepts a richer session without losing payload correlation. */
export function compatibleAggregateCommandSessionExamples(
  stage: typeof stageAggregateSessionCommand,
  command:
    | {
        contractName: 'updateText';
        payload: { brickId: `brk_${string}`; content: string };
      }
    | {
        contractName: 'updateImage';
        payload: { brickId: `brk_${string}`; url: string };
      },
) {
  const brick = makeModel({
    definition: defineModel({ name: 'brick', abbreviation: 'brk' }),
    version: 1,
    attributes: { content: primitives.text(), url: primitives.text() },
    indexes: [],
  });
  const brickId = primitives.id({ abbreviation: 'brk' });
  const updateText = makeContract({
    definition: defineAggregateContract('updateText'),
    version: 1,
    payload: { brickId, content: primitives.text() },
    result: Schema.String,
    operations: { update: brick.operations.update },
    program: ({ payload, operations }) =>
      operations
        .update({
          resourceId: payload.brickId,
          attributes: { content: payload.content },
        })
        .pipe(Effect.as(payload.content)),
  });
  const updateImage = makeContract({
    definition: defineAggregateContract('updateImage'),
    version: 1,
    payload: { brickId, url: primitives.text() },
    result: Schema.String,
    operations: { update: brick.operations.update },
    program: ({ payload, operations }) =>
      operations
        .update({
          resourceId: payload.brickId,
          attributes: { url: payload.url },
        })
        .pipe(Effect.as(payload.url)),
  });
  const updateSite = makeContract({
    definition: defineAggregateContract('updateSite'),
    version: 1,
    payload: { title: primitives.text() },
  });
  const editable = { updateText, updateImage };
  const definition = makeAggregateSessionDefinition<ISystem>()({
    identity: makeIdentity({ userId: primitives.text() }),
    systemName: 'test',
    aggregateName: 'user',
    aggregateVersion: 1,
    actorName: 'user',
    actorVersion: 1,
    sessionName: 'user',
    models: { ...userAggregateReleaseV1.models, brick },
    contracts: { ...editable, updateSite },
  });
  assert<Equals<typeof definition.claimsSchema.Type.identity.userId, string>>();
  assert<
    Equals<
      typeof catalogSessionDefinition.claimsSchema.Type.identity.userId,
      string
    >
  >();
  return (host: IAggregateSession<typeof definition>) => {
    const session: IAggregateCommandSession<typeof editable> = host;
    const payload = { brickId: 'brk_one' as const, content: 'Hello' };
    const staged = stage({ session, contractName: 'updateText', payload });
    if (staged._tag === 'Success') {
      assert<Equals<typeof staged.success.stagingOutcome.result, string>>();
    }
    // @ts-expect-error Contracts not in the compatible session cannot be submitted.
    stage({ session, contractName: 'updateSite', payload: { title: 'Hi' } });
    // @ts-expect-error A command cannot accept another command's payload.
    stage({ session, contractName: 'updateImage', payload });
    const invalidId: string = 'invalid';
    stage({
      session,
      contractName: 'updateText',
      // @ts-expect-error Payload inference cannot widen a required model ID.
      payload: { brickId: invalidId, content: 'Hi' },
    });
    // @ts-expect-error An independent name union is not a correlated command.
    stage({ session, contractName: command.contractName, payload });
    stage({ session, ...command });
  };
}

export function payloadAdapterSignatures() {
  const from = makeContract({
    definition: defineServiceContract('measure'),
    version: 1,
    payload: { count: primitives.number() },
  });
  const payload = { count: primitives.text() };
  const down = (): typeof AdapterRefused => AdapterRefused;

  // @ts-expect-error The original numeric count cannot serve as a string without an up adapter.
  upgradeContract({ from, version: 2, payload, down });

  upgradeContract({
    from,
    version: 2,
    payload,
    down,
    // @ts-expect-error The receiving payload declares only count.
    up: ({ payload: source }) => ({
      count: String(source.count),
      surplus: true,
    }),
  });
  upgradeContract({
    from,
    version: 2,
    payload,
    down,
    up: ({ payload: source }) => ({ count: String(source.count) }),
  });
}

export function knownCommandInference(command: IServiceCommand) {
  const original = makeContract({
    definition: defineServiceContract('inference'),
    version: 1,
    payload: { name: primitives.text() },
  });
  const upgraded = upgradeContract({
    from: original,
    version: 2,
    payload: { count: primitives.number() },
    up: ({ payload }) => ({ ...payload, count: 1 }),
    down: ({ payload }) => ({ name: payload.name }),
  });
  type IInputs = IInferContractCommands<typeof upgraded>;
  type IV1 = IInferCommandPayload<typeof original.payload>;
  type IV2 = IInferCommandPayload<typeof upgraded.payload>;
  assert<Equals<Extract<IInputs, { contractVersion: 1 }>['payload'], IV1>>();
  assert<Equals<Extract<IInputs, { contractVersion: 2 }>['payload'], IV2>>();
  assert<Equals<IV1, { readonly name: string }>>();
  assert<Equals<IV2, { readonly name: string; readonly count: number }>>();
  if (Schema.is(upgraded.knownCommandSchema)(command)) {
    if (command.contractVersion === 1) {
      assert<Equals<typeof command.payload, IV1>>();
      // @ts-expect-error The V1 payload has no V2 count.
      void command.payload.count;
    } else if (command.contractVersion === 2) {
      assert<Equals<typeof command.payload, IV2>>();
    }
  }
}

export function queryInputMustMatchDecoder() {
  makeAggregate({
    definition: defineAggregate({ name: 'query-test' }),
    version: 1,
    actors: {},
    api: {
      count: {
        input: Schema.String,
        // @ts-expect-error The decoder supplies a string to the release query.
        execute: (_db, input: number) => Effect.succeed(input),
      },
    },
  });
}

export function sharedProgramsMustRecord() {
  const operations = { updateReceipt: receiptV1.operations.update };
  const props = { version: 1, payload: {}, operations };
  const voidAggregate = {
    ...props,
    definition: defineAggregateContract('markReceiptSent'),
    program: () => Effect.void,
  };
  const valueService = {
    ...props,
    definition: defineServiceContract('markReceiptSent'),
    result: Schema.Boolean,
    program: () => Effect.succeed(true),
  };
  // @ts-expect-error An unused recording operation does not qualify.
  makeContract(voidAggregate);
  // @ts-expect-error Returning only a value does not qualify.
  makeContract(valueService);
}

export function releaseRecordingExtensions() {
  const version = 1;
  const models = { receipt: receiptV1 };
  const operations = { update: receiptV1.operations.update };
  const payload = { receiptId: primitives.id({ abbreviation: 'rcp' }) };
  const aggregate = makeContract({
    definition: defineAggregateContract('markSent'),
    version,
    payload,
  });
  const service = makeContract({
    definition: defineServiceContract('markSent'),
    version,
    payload,
  });
  const aggregateInput = {
    definition: defineAggregate({ name: 'deliveries' }),
    version,
    models,
    actors: {},
    contracts: { markSent: aggregate },
  };
  const serviceInput = {
    definition: defineService({ name: 'deliveries' }),
    version,
    models,
    contracts: { markSent: service },
  };
  // @ts-expect-error A programless Aggregate command cannot stand alone.
  makeAggregate(aggregateInput);
  // @ts-expect-error A programless Service command cannot stand alone.
  makeService(serviceInput);
  const markAggregate = makeAggregateContractExtension(aggregate, {
    models: {},
    operations,
    program: ({ payload, operations }) =>
      operations.update({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
  const markService = makeServiceContractExtension(service, {
    models: {},
    operations,
    program: ({ payload, operations }) =>
      operations.update({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
  const aggregateRelease = makeAggregate({
    ...aggregateInput,
    extensions: { markSent: markAggregate },
  });
  const serviceRelease = makeService({
    ...serviceInput,
    extensions: { markSent: markService },
  });
  const newSource = upgradeContract({ from: service, version: 2 });
  const mismatched = {
    ...serviceInput,
    contracts: { markSent: newSource },
    extensions: { markSent: markService },
  };
  // @ts-expect-error The extension must be bound to the new contract version.
  makeService(mismatched);
  const readOnly = makeAggregateContractExtension(aggregate, {
    models: { receipt: { model: receiptV1, fields: ['deliveryState'] } },
    operations,
    program: ({ db }) => Effect.asVoid(db.findMany(receiptV1)),
  });
  const nonRecording = {
    ...aggregateInput,
    extensions: { markSent: readOnly },
  };
  // @ts-expect-error An extension that only reads cannot supply the work.
  makeAggregate(nonRecording);
  upgradeAggregate({ branchFrom: aggregateRelease, version: 2 });
  upgradeService({ rebuildFrom: serviceRelease, version: 2 });
  const remove = { version: 2, extensions: { markSent: null } } as const;
  // @ts-expect-error Removing the extension leaves the Aggregate without work.
  upgradeAggregate({ branchFrom: aggregateRelease, ...remove });
  // @ts-expect-error Removing the extension leaves the Service without work.
  upgradeService({ rebuildFrom: serviceRelease, ...remove });
  const withdraw = { ...remove, contracts: { markSent: null } } as const;
  // @ts-expect-error Grant withdrawal keeps the replay implementation.
  upgradeAggregate({ branchFrom: aggregateRelease, ...withdraw });
  upgradeService({
    rebuildFrom: serviceRelease,
    ...withdraw,
    endSupport: ['markSent'],
  });
}

export function inheritedRecordingCallbacks() {
  const payload = {
    receiptId: primitives.id({ abbreviation: 'rcp' }),
    comment: primitives.text(),
  };
  const operations = { update: receiptV1.operations.update };
  const aggregate = makeContract({
    definition: defineAggregateContract('annotateReceipt'),
    version: 1,
    payload,
    operations,
    result: Schema.String,
    program: ({ payload, operations }) =>
      operations
        .update({
          resourceId: payload.receiptId,
          attributes: { failureMessage: payload.comment },
        })
        .pipe(Effect.as(payload.comment)),
  });
  const service = makeContract({
    definition: defineServiceContract('annotateReceipt'),
    version: 1,
    payload,
    operations,
    guard: ({ payload }) => Effect.asVoid(Effect.succeed(payload.comment)),
    result: Schema.Boolean,
    program: ({ payload, operations }) =>
      Effect.gen(function* () {
        if (payload.comment === '') return false;
        yield* operations.update({
          resourceId: payload.receiptId,
          attributes: { failureMessage: payload.comment },
        });
        return true;
      }),
  });
  assert<Equals<Effect.Services<ReturnType<typeof service.evaluate>>, never>>();
  assert<
    Equals<
      Effect.Success<ReturnType<typeof service.evaluate>>['result'],
      boolean
    >
  >();
  makeAggregate({
    definition: defineAggregate({ name: 'messages' }),
    version: 1,
    actors: {},
    models: { receipt: receiptV1 },
    contracts: { annotateReceipt: aggregate },
  });
  makeService({
    definition: defineService({ name: 'notifications' }),
    version: 1,
    models: { receipt: receiptV1 },
    contracts: { annotateReceipt: service },
    extensions: {
      annotateReceipt: makeServiceContractExtension(service, {
        models: {},
        operations: {},
        program: () => Effect.void,
      }),
    },
  });
  upgradeContract({ from: aggregate, version: 2 });
  upgradeContract({ from: service, version: 2 });
  // @ts-expect-error The inherited Aggregate program reads comment.
  upgradeContract({ from: aggregate, version: 2, payload: { comment: null } });
  // @ts-expect-error The inherited Service guard and program read comment.
  upgradeContract({ from: service, version: 2, payload: { comment: null } });
  // @ts-expect-error The inherited Aggregate program returns a string.
  upgradeContract({ from: aggregate, version: 2, result: Schema.Boolean });
  // @ts-expect-error The inherited Service program returns a boolean.
  upgradeContract({ from: service, version: 2, result: Schema.String });
  const aggregateReplacement = {
    from: aggregate,
    version: 2,
    program: () => Effect.succeed('read'),
  };
  const serviceReplacement = {
    from: service,
    version: 2,
    program: () => Effect.succeed(true),
  };
  // @ts-expect-error A query-only Aggregate replacement cannot inherit proof.
  upgradeContract(aggregateReplacement);
  // @ts-expect-error A query-only Service replacement cannot inherit proof.
  upgradeContract(serviceReplacement);
}

export function inheritedCallbackSignatures() {
  const writes = { update: receiptV1.operations.update };
  const receiptId = primitives.id({ abbreviation: 'rcp' });
  const service = makeContract({
    definition: defineServiceContract('markFailed'),
    version: 1,
    payload: { receiptId, comment: primitives.text() },
    operations: writes,
    guard: (_input: { payload: { receiptId: `rcp_${string}` } }) => Effect.void,
    program: ({
      payload,
      operations,
    }: {
      payload: { receiptId: `rcp_${string}` };
      operations: IRecordingOperations<typeof writes>;
    }) =>
      operations.update({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'failed' },
      }),
  });
  upgradeContract({
    from: service,
    version: 2,
    payload: { comment: null },
    up: ({ payload }) => ({ receiptId: payload.receiptId }),
    down: ({ payload }) => ({ ...payload, comment: '' }),
  });
  // @ts-expect-error The program still requires update.
  upgradeContract({ from: service, version: 2, operations: { update: null } });

  const owner = makeContract({
    definition: defineAggregateContract('archive'),
    version: 1,
    payload: {},
    models: { receipt: { model: receiptV1, fields: ['deliveryState'] } },
    guard: ({ db }) => Effect.asVoid(db.findMany(receiptV1)),
    operations: writes,
    program: ({ db, operations }) =>
      db.findMany(receiptV1).pipe(
        Effect.andThen(
          operations.update({
            resourceId: 'rcp_one',
            attributes: { deliveryState: 'failed' },
          }),
        ),
      ),
  });
  const upgradedOwner = upgradeContract({ from: owner, version: 2 });
  assert<
    Equals<
      NonNullable<
        (typeof upgradedOwner)['__callbackTypes']
      >['hasSharedProgram'],
      true
    >
  >();
  const scheduledOwner = makeAggregate({
    definition: defineAggregate({ name: 'receipt-expiry' }),
    version: 2,
    models: { receipt: receiptV1 },
    actors: {},
    scheduledContracts: { archive: upgradedOwner },
    onEvaluatedCommand: () => Effect.void,
  });
  assert<
    Equals<
      typeof scheduledOwner.scheduledContracts.archive,
      typeof upgradedOwner
    >
  >();
  // @ts-expect-error The original owner guard and program need the receipt projection.
  upgradeContract({ from: owner, version: 2, models: { receipt: null } });
  const removedRead = {
    from: owner,
    version: 2,
    models: { receipt: null },
  } as const;
  const replacementProgram = ({
    operations,
  }: {
    operations: IRecordingOperations<typeof writes>;
  }) =>
    operations.update({
      resourceId: 'rcp_one',
      attributes: { deliveryState: 'failed' },
    });
  // @ts-expect-error Replacing only the program leaves the original guard incompatible.
  upgradeContract({ ...removedRead, program: replacementProgram });
  upgradeContract({
    ...removedRead,
    guard: () => Effect.void,
    program: replacementProgram,
  });
}

{
  type IScheduledAdmission =
    | typeof ScheduledAggregateAdmissionSchema.Type
    | typeof ScheduledServiceAdmissionSchema.Type;
  assert<
    Equals<
      Extract<
        keyof IScheduledAdmission,
        | 'actorName'
        | 'actorVersion'
        | 'claims'
        | 'nodeId'
        | 'pushIndex'
        | 'sessionId'
      >,
      never
    >
  >();
  assert<
    Equals<keyof IScheduledAdmission['schedule'], 'key' | 'sourceIndex'>
  >();
  assert<Equals<IScheduledAdmission['schedule']['sourceIndex'], number>>();
}
