import {
  RecordedAggregateInputSchema,
  RecordedServiceInputSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import type { ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import {
  makeAbbreviationIdSchema,
  makeTable,
  primitives,
} from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';

import { checkAdmissionGrant } from '../ownerOperations/admissionGrant.js';
import { recordedAuthority } from '../ownerOperations/recordedAuthority.js';

const sourceIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const operationIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
export const deliveryPositionSchema = Schema.Struct({
  sourceIndex,
  operationIndex,
});
export type IRecordedPosition = typeof deliveryPositionSchema.Type;
const AggregateProducerSchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
});
const ServiceProducerSchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
});

const ProducerAcknowledgementSchema = Schema.Struct({
  id: makeAbbreviationIdSchema('cmd'),
  acknowledgedSourceIndex: Schema.Number,
  acknowledgedOperationIndex: Schema.Number,
  destinationIndex: Schema.Number,
});
export type IProducerAcknowledgement =
  typeof ProducerAcknowledgementSchema.Type;

const RecordedAdmissionBindingSchema = Schema.Struct({
  destination: Schema.Union([AggregateProducerSchema, ServiceProducerSchema]),
  source: Schema.NonEmptyString,
  position: deliveryPositionSchema,
  command: Schema.Union([
    RecordedAggregateInputSchema,
    RecordedServiceInputSchema,
  ]),
});
export type IRecordedAdmissionBinding =
  typeof RecordedAdmissionBindingSchema.Type;

export const RecordedAdmissionSchema = Schema.Union([
  ProducerAcknowledgementSchema,
  Schema.Struct({
    _tag: Schema.Literal('AdmissionRefused'),
    ...RecordedAdmissionBindingSchema.fields,
    diagnostic: Schema.Literal('command-admission-grant-invalid'),
  }),
]);

export type IRecordedAdmissionEvidence =
  | ISystemSpec
  | { unchecked: ISystemSpec };

/** A remote grant error only prompts a fresh read of the addressed declaration. */
export const readRecordedAdmissionEvidence = Effect.fn(
  'readRecordedAdmissionEvidence',
)(function* <E extends { code: string }, R>(props: {
  validate: Effect.Effect<ISystemSpec, E, R>;
  readSpec: Effect.Effect<ISystemSpec, E, R>;
}): Effect.fn.Return<IRecordedAdmissionEvidence, E, R> {
  const { validate, readSpec } = props;
  return yield* validate.pipe(
    Effect.catch(error =>
      error.code === 'command-admission-grant-invalid'
        ? readSpec.pipe(Effect.map(unchecked => ({ unchecked })))
        : Effect.fail(error),
    ),
  );
});

/** Only the pinned release's own grant can prove a refusal. An unchecked
 * declaration can establish a denial but can never authorize an append. */
export const checkRecordedGrant = Effect.fn('checkRecordedGrant')(function* <
  COMMAND extends IRecordedAdmissionBinding['command'],
>(props: {
  evidence: IRecordedAdmissionEvidence;
  binding: IRecordedAdmissionBinding & { command: COMMAND };
}) {
  const { evidence, binding } = props;
  const { command, source, position } = binding;
  const registered = 'unchecked' in evidence ? evidence.unchecked : evidence;
  const { name, version, owner } =
    'aggregateName' in command
      ? {
          name: command.aggregateName,
          version: command.aggregateVersion,
          owner: registered.aggregates[command.aggregateName],
        }
      : {
          name: command.serviceName,
          version: command.serviceVersion,
          owner: registered.services[command.serviceName],
        };
  const release = owner?.releases[version];
  const actorVersion = release?.actors.system;
  const actor =
    actorVersion === undefined
      ? undefined
      : owner?.actorVersions.system?.[actorVersion];
  const contractVersion = release?.contracts[command.commandName];
  const contract =
    contractVersion === undefined
      ? undefined
      : owner?.contractVersions[command.commandName]?.[contractVersion];
  // A missing declaration cannot prove that the release withheld a grant.
  if (
    release?.name !== name ||
    release.version !== version ||
    contract?.commandName !== command.commandName ||
    contract.version !== contractVersion ||
    (actorVersion !== undefined &&
      (actor?.name !== 'system' ||
        actor.version !== actorVersion ||
        actor.authentication !== undefined))
  ) {
    return yield* makeZerospinError('command-admission-contract-unavailable');
  }
  const recorded = {
    ...command,
    source,
    ...position,
    origin: 'recorded' as const,
  };
  const grant = yield* Effect.fn('recordedCommandProducer.resolveGrant')(
    function* () {
      const principal = yield* recordedAuthority({
        command: recorded,
        registered,
      });
      const input = { ...recorded, ...principal };
      yield* checkAdmissionGrant({ command: input, systemSpec: registered });
      return input;
    },
  )().pipe(Effect.result);
  if (Result.isFailure(grant)) {
    if (grant.failure.code !== 'command-admission-grant-invalid') {
      return yield* grant.failure;
    }
    return {
      _tag: 'AdmissionRefused' as const,
      ...binding,
      diagnostic: 'command-admission-grant-invalid' as const,
    };
  }
  if ('unchecked' in evidence) {
    return yield* makeZerospinError('command-admission-grant-invalid');
  }
  return { input: grant.success, registered };
});

export const aggregateCommandProducer = {
  schema: AggregateProducerSchema,
  address: (source: typeof AggregateProducerSchema.Type) =>
    JSON.stringify([source.systemId, source.aggregateName, source.aggregateId]),
};

export const serviceCommandProducer = {
  schema: ServiceProducerSchema,
  address: (source: typeof ServiceProducerSchema.Type) =>
    JSON.stringify([source.systemId, source.serviceName]),
};

export const recordedCommandProducerDbConfig = makeDbConfig({
  tables: {
    recordedCommandCheckpoints: makeTable({
      name: 'recordedCommandCheckpoints',
      shape: {
        source: primitives.text({ primaryKey: true }),
        sourceIndex: primitives.integer(),
        operationIndex: primitives.integer(),
        destinationIndex: primitives.integer(),
      },
    }),
  },
});
const table = recordedCommandProducerDbConfig.schema.recordedCommandCheckpoints;

/** Gaps are legal. Only the latest position proves an assignment. */
export function readRecordedPosition(
  db: Pick<ITx, 'select'>,
  source: string,
  position: IRecordedPosition,
) {
  const { sourceIndex, operationIndex, destinationIndex } = table;
  const checkpoint = db
    .select({ sourceIndex, operationIndex, destinationIndex })
    .from(table)
    .where(eq(table.source, source))
    .get();
  if (!checkpoint) return undefined;
  const order =
    position.sourceIndex - checkpoint.sourceIndex ||
    position.operationIndex - checkpoint.operationIndex;
  if (order > 0) return undefined;
  if (order < 0) {
    return Effect.fail(makeZerospinError('recorded-command-position-stale'));
  }
  return Effect.succeed({
    destinationIndex: checkpoint.destinationIndex,
    id: null,
  });
}

export function writeRecordedPosition(
  tx: ITx,
  source: string,
  position: IRecordedPosition,
  destinationIndex: number,
) {
  tx.insert(table)
    .values({ source, ...position, destinationIndex })
    .onConflictDoUpdate({
      target: table.source,
      set: { ...position, destinationIndex },
    })
    .run();
}
