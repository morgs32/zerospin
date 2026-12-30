import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import type { IInferContractCommands } from '@zerospin/core/contracts/InferCommands';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import type {
  IAggregateCommand,
  IInferFailure,
  IServiceCommand,
} from '@zerospin/core/contracts/types';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import * as sharedSdk from '@zerospin/sdk';
import { makeContinuation } from '@zerospin/sdk/server';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { assert, type Equals } from 'tsafe';

import { receiptsServiceReleaseV1 } from './fixtures/receipts/receiptsServiceReleaseV1.ts';
import {
  recordReceiptDelivery,
  sendExternalReceiptV1,
} from './fixtures/receipts/sendExternalReceiptV1.ts';

const { ContractError } = sharedSdk;
const game = makeModel({
  definition: defineModel({ name: 'game', abbreviation: 'gam' }),
  version: 1,
  attributes: { board: primitives.text() },
  indexes: [],
});
const moveDefinition = defineAggregateExternalContract({
  name: 'playExternalOMove',
  version: 1,
  payload: {
    id: primitives.id({ abbreviation: 'gam' }),
    board: primitives.text(),
  },
  response: Schema.Struct({ square: Schema.Int }),
});

/** Private continuations take their child ID and the exact external request input. */
export function continuationExternalExamples() {
  // @ts-expect-error Browser-safe SDK exports omit the executable constructor.
  void sharedSdk.makeContinuation;
  const nextDefinition = defineAggregateExternalContract({
    name: 'playExternalOMove',
    version: 2,
    payload: { ...moveDefinition.payload, reason: primitives.text() },
    response: Schema.Struct({ square: Schema.Int }),
  });
  const continuation = makeContinuation({
    definition: defineAggregateContract('finishMove'),
    version: 1,
    continues: nextDefinition,
    models: { game: { model: game, fields: ['board'] } },
    operations: { update: game.operations.update },
    failures: { stale: ContractError.schema({ code: 'stale-move' }) },
    program: input => {
      const { commandId, payload, outcome, aggregateId, operations, failures } =
        input;
      assert<Equals<typeof commandId, IAggregateCommand['id']>>();
      assert<Equals<typeof aggregateId, string>>();
      // @ts-expect-error A continuation receives the child ID directly.
      void input.command;
      assert<Equals<typeof payload.reason, string>>();
      assert<Equals<typeof outcome.recordedAt, Date>>();
      if (outcome._tag === 'Success') {
        assert<Equals<typeof outcome.success.square, number>>();
        if (outcome.success.square < 0) {
          return Effect.fail(failures.stale.make());
        }
      } else {
        assert<
          Equals<typeof outcome.failure.code, 'external-request-failed'>
        >();
      }
      // @ts-expect-error External requests have no admission refusal.
      if (outcome._tag === 'AdmissionRefused') return Effect.void;
      return operations.update({
        resourceId: payload.id,
        attributes: { board: payload.board },
      });
    },
  });
  assert<Equals<IInferFailure<typeof continuation>['code'], 'stale-move'>>();
  const next = makeExternalContract({
    definition: nextDefinition,
    continuation,
    request: ({ aggregateId, payload }) => {
      assert<Equals<typeof aggregateId, string>>();
      assert<Equals<typeof payload.reason, string>>();
      return Effect.succeed({ square: 4 });
    },
  });
  makeExternalContract({
    definition: moveDefinition,
    request: () => Effect.succeed({ square: 4 }),
    // @ts-expect-error A different version of the request cannot issue this continuation.
    continuation,
  });
  assert<Equals<typeof next.external.definition, typeof nextDefinition>>();
  assert<
    Equals<
      Effect.Success<ReturnType<typeof next.external.request>>,
      { readonly square: number }
    >
  >();

  const receipt = makeContinuation({
    definition: defineServiceContract('confirmReceipt'),
    version: 1,
    continues: sendExternalReceiptV1.external.definition,
    models: {},
    operations: {},
    program: ({ commandId, payload, outcome }) => {
      assert<Equals<typeof commandId, IServiceCommand['id']>>();
      assert<Equals<typeof payload.receiptId, `rcp_${string}`>>();
      assert<Equals<typeof outcome.recordedAt, Date>>();
      if (outcome._tag === 'Success') {
        assert<Equals<typeof outcome.success.reference, string>>();
      }
      return Effect.void;
    },
  });
  // @ts-expect-error Service continuations cannot have an extension either.
  makeServiceContractExtension(receipt, {
    models: {},
    operations: {},
    program: () => Effect.void,
  });

  const rebuilt = upgradeService({
    rebuildFrom: receiptsServiceReleaseV1,
    version: 2,
    external: { sendExternalReceipt: null },
  });
  assert<Equals<typeof rebuilt.version, 2>>();
  // @ts-expect-error A retained continuation does not become a fresh grant.
  void rebuilt.contracts.recordReceiptDelivery;
  makeServiceSessionDefinition({
    systemName: 'mail',
    serviceName: rebuilt.name,
    serviceVersion: rebuilt.version,
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'mail',
    identity: makeIdentity({ userId: primitives.text() }),
    models: rebuilt.models,
    // @ts-expect-error A Service Session cannot include a retained continuation.
    contracts: { recordReceiptDelivery },
  });
}

/** Ordinary programs record async descriptions with family-safe complete payloads. */
export function continuationCommandExamples() {
  const aggregate = {
    aggregate: defineAggregate({ name: 'command-destination' }),
    version: 1,
  };
  const service = {
    service: defineService({ name: 'command-destination' }),
    version: 1,
  };
  const child = { version: 1, payload: { value: primitives.text() } };
  const aggregateContract = makeContract({
    definition: defineAggregateContract('aggregateChild'),
    ...child,
  });
  const serviceContract = makeContract({
    definition: defineServiceContract('serviceChild'),
    ...child,
    failures: { closed: ContractError.schema({ code: 'destination-closed' }) },
    result: Schema.NumberFromString,
    operations: { update: game.operations.update },
    program: ({ payload, operations }) =>
      operations
        .update({ resourceId: 'gam_one', attributes: { board: payload.value } })
        .pipe(Effect.as(1)),
  });
  const aggregateCommand = makeCommandOperation({
    destination: aggregate,
    contract: aggregateContract,
  });
  const finish = makeContinuation({
    definition: defineAggregateContract('finish'),
    version: 1,
    continues: serviceContract,
    models: { game: { model: game, fields: ['board'] } },
    operations: { update: game.operations.update },
    failures: { stale: ContractError.schema({ code: 'stale-board' }) },
    program: ({ commandId, payload, outcome, operations, failures }) => {
      assert<Equals<typeof commandId, IAggregateCommand['id']>>();
      assert<Equals<typeof payload.value, string>>();
      assert<Equals<keyof typeof failures, 'stale'>>();
      if (payload.value === '') return Effect.fail(failures.stale.make());
      if (outcome._tag === 'AdmissionRefused') {
        // @ts-expect-error A refusal has no finalization time.
        void outcome.finalizedAt;
      } else {
        assert<Equals<typeof outcome.finalizedAt, Date>>();
        if (outcome._tag === 'Success') {
          assert<Equals<typeof outcome.success, number>>();
        } else {
          assert<Equals<typeof outcome.failure.code, string>>();
        }
      }
      return operations.update({
        resourceId: 'gam_one',
        attributes: { board: payload.value },
      });
    },
  });
  assert<Equals<IInferFailure<typeof finish>['code'], 'stale-board'>>();
  makeContinuation({
    definition: defineAggregateContract('invalidRefusal'),
    version: 1,
    continues: serviceContract,
    models: {},
    operations: {},
    failures: finish.failures,
    // @ts-expect-error A destination failure is not a declared local refusal.
    program: () => Effect.fail(serviceContract.failures.closed.make()),
  });
  const serviceCommand = makeCommandOperation({
    destination: service,
    contract: serviceContract,
    continuation: finish,
  });
  makeCommandOperation({
    destination: aggregate,
    contract: aggregateContract,
    // @ts-expect-error The operation must invoke the exact command the continuation continues.
    continuation: finish,
  });
  makeCommandOperation({
    destination: aggregate,
    // @ts-expect-error A continuation cannot be a destination.
    contract: finish,
  });
  makeContinuation({
    definition: defineAggregateContract('invalid'),
    version: 1,
    continues: serviceContract,
    // @ts-expect-error A continuation may only record model changes.
    operations: { send: aggregateCommand },
    program: () => Effect.void,
  });
  // @ts-expect-error A continuation cannot have an extension, even for local work.
  makeAggregateContractExtension(finish, {
    models: {},
    operations: { update: game.operations.update },
    program: () => Effect.void,
  });
  const source = makeContract({
    definition: defineAggregateContract('source'),
    version: 1,
    payload: child.payload,
    operations: { update: game.operations.update },
    program: ({ payload, operations }) =>
      operations.update({
        resourceId: 'gam_one',
        attributes: { board: payload.value },
      }),
  });
  const extension = makeAggregateContractExtension(source, {
    models: {},
    operations: { serviceCommand },
    program: ({ payload, operations }) =>
      operations.serviceCommand({ payload }),
  });
  const release = makeAggregate({
    definition: aggregate.aggregate,
    version: 1,
    models: { game },
    actors: {},
    contracts: { source },
    extensions: { source: extension },
  });
  // @ts-expect-error An operation's private implementation is not an invocation grant.
  void release.contracts.finish;
  const branched = upgradeAggregate({
    branchFrom: release,
    version: 2,
    extensions: { source: null },
  });
  assert<Equals<typeof branched.version, 2>>();
  assert<Equals<typeof branched.contracts.source, typeof source>>();
  // @ts-expect-error A retained continuation does not become a fresh grant.
  void branched.contracts.finish;
  makeAggregateSessionDefinition<ISystem>()({
    systemName: 'store',
    aggregateName: branched.name,
    aggregateVersion: branched.version,
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'store',
    identity: makeIdentity({ userId: primitives.text() }),
    models: branched.models,
    // @ts-expect-error An Aggregate Session cannot include a retained continuation.
    contracts: { finish },
  });
  assert<
    Equals<
      IInferContractCommands<typeof finish>['payload']['payload']['value'],
      string
    >
  >();
  assert<
    Equals<typeof finish.knownCommandSchema.Type.payload.payload.value, string>
  >();
  makeAggregate({
    definition: aggregate.aggregate,
    version: 1,
    actors: {},
    // @ts-expect-error A continuation cannot be explicitly registered.
    contracts: { finish },
  });
  makeActor({
    definition: defineAggregateActor({ name: 'operator' }),
    version: 1,
    db: makeQueryDbVersion({ models: {} }),
    selections: {},
    authentication: {
      identity: makeIdentity({ userId: primitives.text() }),
      credentialsSchema: Schema.String,
      authenticate: () => Effect.die('unused'),
    },
    // @ts-expect-error A continuation cannot be granted to an Actor.
    contracts: { finish },
  });
  const payload = { value: 'complete' };
  aggregateCommand.make({ aggregateId: 'instance', payload });
  serviceCommand.make({ payload });
  // @ts-expect-error Aggregate commands require an instance ID.
  aggregateCommand.make({ payload });
  // @ts-expect-error Service commands cannot name an Aggregate instance.
  serviceCommand.make({ aggregateId: 'instance', payload });
  // @ts-expect-error Destination payloads retain their exact shape.
  serviceCommand.make({ payload: { value: 1 } });
  // @ts-expect-error Aggregate destinations require Aggregate contracts.
  makeCommandOperation({ destination: aggregate, contract: serviceContract });
  // @ts-expect-error Service destinations require Service contracts.
  makeCommandOperation({ destination: service, contract: aggregateContract });
  makeContract({
    definition: defineServiceContract('child'),
    version: 1,
    // @ts-expect-error No ordinary contract overload accepts authentication claims.
    payload: {},
    claims: Schema.Struct({ userId: Schema.String }),
  });
  makeCommandOperation({
    destination: service,
    // @ts-expect-error External implementations cannot be command destinations.
    contract: sendExternalReceiptV1,
  });
  makeContract({
    definition: defineAggregateContract('aggregateEmits'),
    version: 1,
    payload: {},
    operations: {
      aggregateCommand,
      serviceCommand,
      external: moveDefinition.externalOperation,
    },
  });
  makeContract({
    definition: defineServiceContract('serviceEmits'),
    version: 1,
    payload: {},
    operations: {
      aggregateCommand,
      serviceCommand,
      external: sendExternalReceiptV1.external.definition.externalOperation,
    },
  });
}
