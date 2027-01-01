/** Compile only: verification calls cross public declaration boundaries. */
import { makeActor } from '@zerospin/core/actor/makeActor';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import type { IRecordingOperations } from '@zerospin/core/contracts/operationDefinition';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { ContractError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { Effect, Schema } from 'effect';

import { receiptV1 } from './fixtures/receipts/receiptV1.ts';

const payload = {
  receiptId: primitives.id({ abbreviation: receiptV1.abbreviation }),
};
const models = { receipt: receiptV1 };
const operations = { deliver: receiptV1.operations.update };
const credentials = {
  identity: makeIdentity({ userId: primitives.text() }),
  credentialsSchema: Schema.String,
  authenticate: (input: { credentials: string }) =>
    Effect.succeed({ identity: { userId: input.credentials } }),
};
const actor = {
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  authentication: credentials,
} as const;

export function inheritedClosedOverFailure() {
  const unavailable = ContractError.schema({ code: 'delivery-unavailable' });
  const failures = { unavailable: null } as const;
  const deliver = makeContract({
    definition: defineServiceContract('deliver'),
    version: 1,
    payload,
    operations,
    failures: { unavailable },
    program: ({ payload, operations }) =>
      operations
        .deliver({
          resourceId: payload.receiptId,
          attributes: { deliveryState: 'sent' },
        })
        .pipe(Effect.andThen(Effect.fail(unavailable.make()))),
  });
  upgradeContract({ from: deliver, version: 2 });
  // @ts-expect-error The inherited program can still fail with delivery-unavailable.
  upgradeContract({ from: deliver, version: 2, failures });

  const schedule = makeContract({
    definition: defineAggregateContract('scheduleDelivery'),
    version: 1,
    payload,
    failures: { unavailable },
    guard: () => Effect.fail(unavailable.make()),
    operations,
    program: ({ payload, operations }) =>
      operations.deliver({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
  upgradeContract({ from: schedule, version: 2 });
  // @ts-expect-error The inherited scheduling contract guard can still fail with delivery-unavailable.
  upgradeContract({ from: schedule, version: 2, failures });
  upgradeContract({
    from: schedule,
    version: 2,
    failures,
    guard: () => Effect.void,
    program: ({ payload, operations }) =>
      operations.deliver({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
}

export function retiredRecordingExtensions(keepExtension: boolean) {
  const deliver = makeContract({
    definition: defineAggregateContract('deliver'),
    version: 1,
    payload,
  });
  const member = makeActor({
    definition: defineAggregateActor({ name: 'member' }),
    ...actor,
    contracts: { deliver },
  });
  const extension = makeAggregateContractExtension(deliver, {
    models: {},
    operations,
    program: ({ payload, operations }) =>
      operations.deliver({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
  const owner = {
    definition: defineAggregate({ name: 'delivering' }),
    version: 1,
    models,
    actors: { member },
  } as const;
  const erased: Omit<typeof extension, '__recordsOperations'> = extension;
  const missingProof = { ...owner, extensions: { deliver: erased } };
  // @ts-expect-error The extension must carry evidence of its recording Effect.
  makeAggregate(missingProof);

  const original = makeAggregate({
    ...owner,
    extensions: { deliver: extension },
  });
  const optionalExtensions: typeof owner & {
    extensions?: { deliver: typeof extension };
  } = owner;
  // @ts-expect-error A programless contract needs an extension that is present.
  makeAggregate(optionalExtensions);
  const maybeRemoved = {
    branchFrom: original,
    version: 2,
    extensions: { deliver: keepExtension ? extension : null },
  } as const;
  // @ts-expect-error The sole extension must survive every possible patch.
  upgradeAggregate(maybeRemoved);
  const retired = upgradeAggregate({
    branchFrom: original,
    version: 2,
    actors: {
      member: upgradeActor({ from: member, contracts: { deliver: null } }),
    },
    endSupport: ['deliver'],
    extensions: { deliver: null },
  });
  upgradeAggregate({ branchFrom: retired, version: 3 });
}

export function optionalRecordingProgram(props: {
  definition: ReturnType<typeof defineServiceContract<'deliver'>>;
  version: 1;
  payload: typeof payload;
  program?: () => ReturnType<
    IRecordingOperations<typeof operations>['deliver']
  >;
}) {
  const deliver = makeContract(props);
  const release = {
    definition: defineService({ name: 'delivering' }),
    version: 1,
    contracts: { deliver },
  } as const;
  // @ts-expect-error A maybe-absent shared program needs an exact extension.
  makeService(release);
}

export function inheritedGuardChoices(
  useComment: boolean,
  replacement: { guard?: () => typeof Effect.void },
) {
  const readComment = (input: { payload: { comment: string } }) =>
    Effect.asVoid(Effect.succeed(input.payload.comment));
  const readNote = (input: { payload: { note: string } }) =>
    Effect.asVoid(Effect.succeed(input.payload.note));
  const deliver = makeContract({
    definition: defineServiceContract('deliver'),
    version: 1,
    payload: {
      ...payload,
      comment: primitives.text(),
      note: primitives.text(),
    },
    guard: useComment ? readComment : readNote,
  });
  const removeComment = {
    payload: { comment: null },
    up: ({
      payload: { note, receiptId },
    }: {
      payload: { note: string; receiptId: `rcp_${string}` };
    }) => ({ note, receiptId }),
    down: (): typeof AdapterRefused => AdapterRefused,
  } as const;
  // @ts-expect-error The actual inherited guard may read comment.
  upgradeContract({ from: deliver, version: 2, ...removeComment });

  const upgraded = upgradeContract({
    from: deliver,
    version: 2,
    ...replacement,
  });
  // @ts-expect-error The optional replacement may have left the original guard in use.
  upgradeContract({ from: upgraded, version: 3, ...removeComment });
  upgradeContract({
    from: upgraded,
    version: 3,
    ...removeComment,
    guard: readNote,
  });
}

export function optionalScheduleResult(codec: {
  result?: typeof Schema.String;
}) {
  const props = {
    definition: defineAggregateContract('scheduleDelivery'),
    version: 1,
    payload,
    operations,
  } as const;
  const program = ({
    payload,
    operations: writes,
  }: {
    payload: { receiptId: `rcp_${string}` };
    operations: IRecordingOperations<typeof operations>;
  }) =>
    writes
      .deliver({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      })
      .pipe(Effect.as('scheduled'));
  // @ts-expect-error An omitted codec defaults to void.
  makeContract({ ...props, ...codec, program });
  const schedule = makeContract(props);
  // @ts-expect-error An omitted codec inherits the preceding void result.
  upgradeContract({ from: schedule, version: 2, ...codec, program });
  upgradeContract({
    from: schedule,
    version: 2,
    result: Schema.String,
    program,
  });
}

export function retainedRecordingExtensions() {
  const deliver = makeContract({
    definition: defineServiceContract('deliver'),
    version: 1,
    payload,
  });
  const member = makeActor({
    definition: defineServiceActor({ name: 'member' }),
    ...actor,
    contracts: { deliver },
  });
  const extension = makeServiceContractExtension(deliver, {
    models: {},
    operations,
    program: ({ payload, operations }) =>
      operations.deliver({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
  const original = makeService({
    definition: defineService({ name: 'delivering' }),
    version: 1,
    models,
    actors: { member },
    extensions: { deliver: extension },
  });
  const shared = upgradeContract({
    from: deliver,
    version: 2,
    operations,
    program: ({ payload, operations }) =>
      operations.deliver({
        resourceId: payload.receiptId,
        attributes: { deliveryState: 'sent' },
      }),
  });
  const current = upgradeService({
    branchFrom: original,
    version: 2,
    actors: {
      member: upgradeActor({ from: member, contracts: { deliver: null } }),
    },
    contracts: { deliver: shared },
    extensions: { deliver: null },
  });
  // Older Actor history cannot displace the retained V2 shared program.
  upgradeService({
    branchFrom: current,
    version: 3,
    contracts: { deliver: null },
  });
}
