import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import {
  ExternalOperationPositionSchema,
  type IExternalOperationPosition,
} from '@zerospin/core/contracts/CommandSchema';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import type { IExternalOutcome } from '@zerospin/core/contracts/ExternalOutcomeSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  mapParseError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { makeShapeCodecs } from '@zerospin/shapes';
import { eq, ne } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { runWorkerPromise } from '../workerConfiguration/workerConfiguration.js';

import { externalOperationAt } from './externalOperationAt.js';
import { invocationDbConfig } from './invocationDbConfig.js';
import { InvocationStatus } from './invocationStorage.js';
import { readExternalServiceApi } from './readExternalServiceApi.js';
import { resolveWorkContract } from './resolveWorkContract.js';

const invocationTable = invocationDbConfig.tables.externalInvocations;
const invocationFields = invocationTable.codec.fields;
type IAssignment = typeof invocationFields.assignment.Type;
type ISubmission = NonNullable<typeof invocationFields.submission.Type>;
type IRelease = IAnyAggregateRelease | IAnyServiceRelease;

const PendingInvocationSteps = Schema.Array(
  Schema.Struct({
    ...ExternalOperationPositionSchema.fields,
    enqueueIndex: invocationFields.enqueueIndex,
    step: InvocationStatus,
    conflict: invocationFields.conflict,
  }),
);

const recoveryName = 'externalInvocations';

const claimInvocationTx = makeTx('VersionRepo.claimInvocation')(function* (
  tx: ITx<typeof invocationDbConfig>,
  enqueueIndex: number,
) {
  const position = eq(
    invocationDbConfig.schema.externalInvocations.enqueueIndex,
    enqueueIndex,
  );
  const claim = tx
    .select()
    .from(invocationDbConfig.schema.externalInvocations)
    .where(position)
    .get();
  if (!claim) return;
  if (claim.status === 'queued') {
    tx.update(invocationDbConfig.schema.externalInvocations)
      .set({ status: 'running' })
      .where(position)
      .run();
  }
  return yield* invocationTable.decodeRow(claim);
});

const enqueueInvocationTx = makeTx('VersionRepo.enqueueInvocation')(function* (
  tx: ITx<typeof invocationDbConfig>,
  work: IAssignment,
) {
  const row = yield* invocationTable.encodeRow({
    enqueueIndex: work.enqueueIndex,
    parentCommandId: work.parentCommandId,
    operationIndex: work.operationIndex,
    assignment: work,
    status: 'queued',
    externalOutcome: null,
    submission: null,
    conflict: null,
  });
  tx.insert(invocationDbConfig.schema.externalInvocations).values(row).run();
  tx.insert(invocationDbConfig.schema.externalInvocationProgress)
    .values({
      singletonId: 1,
      acknowledgedEnqueueIndex: work.enqueueIndex,
    })
    .onConflictDoUpdate({
      target: invocationDbConfig.schema.externalInvocationProgress.singletonId,
      set: { acknowledgedEnqueueIndex: work.enqueueIndex },
    })
    .run();
});

const requestInvocation = Effect.fn('VersionRepo.requestInvocation')(function* (
  release: IRelease,
  assignment: IAssignment,
) {
  const contract = yield* resolveWorkContract(release, assignment);
  if (!contract.external) {
    return yield* makeZerospinError(
      'external-operation-definition-unavailable',
    );
  }
  const payload = yield* Schema.decodeUnknownEffect(
    makeShapeCodecs(contract.payload).portableCompleteCodec,
  )(assignment.payload, { onExcessProperty: 'error' });
  return yield* provideReleaseLayer(
    release,
    executeExternalRequest({
      external: contract.external,
      payload,
      readServiceApi: readExternalServiceApi(assignment.externalContractName),
    }),
  );
});

/** A single version Repo owns its enqueue cursor, live requests and unacknowledged deliveries. */
export function makeInvocationRunner<
  WORK extends IAssignment,
  SUBMISSION extends ISubmission,
  ACKNOWLEDGEMENT,
>(props: {
  db: IDb;
  recoveryRegistry: IRecoveryRegistry;
  background(promise: Promise<void>): void;
  getRelease(): IRelease;
  assignment: Schema.Codec<WORK, WORK>;
  submission: Schema.Codec<SUBMISSION, SUBMISSION>;
  acknowledgementSchema(
    submission: SUBMISSION,
  ): Schema.Codec<ACKNOWLEDGEMENT, ACKNOWLEDGEMENT>;
  destination:
    | { serviceName: string; serviceVersion: number }
    | { aggregateName: string; aggregateVersion: number; aggregateId: string };
  admit(
    submission: SUBMISSION,
  ): Promise<IRpcEnvelope<NoInfer<ACKNOWLEDGEMENT>, IZerospinErrorJson>>;
}) {
  const { db, recoveryRegistry } = props;
  const scheduling = Semaphore.makeUnsafe(1);
  const live = new Set<number>();
  const submissionField = invocationFields.submission.pipe(
    Schema.decodeTo(Schema.NullOr(props.submission)),
  );
  const pending = () =>
    db
      .select({
        enqueueIndex:
          invocationDbConfig.schema.externalInvocations.enqueueIndex,
      })
      .from(invocationDbConfig.schema.externalInvocations)
      .where(
        ne(invocationDbConfig.schema.externalInvocations.status, 'conflict'),
      );

  const releaseIfIdle = Effect.suspend(() =>
    live.size || pending().limit(1).get()
      ? Effect.void
      : recoveryRegistry.release(recoveryName),
  ).pipe(scheduling.withPermits(1));

  async function run(enqueueIndex: number): Promise<void> {
    if (live.has(enqueueIndex)) return;
    live.add(enqueueIndex);
    try {
      const position = eq(
        invocationDbConfig.schema.externalInvocations.enqueueIndex,
        enqueueIndex,
      );
      const row = await Effect.runPromise(claimInvocationTx(db, enqueueIndex));
      if (!row || row.status === 'conflict') return;
      const work = Schema.decodeUnknownSync(props.assignment)(row.assignment);
      let submission: SUBMISSION;
      if (row.submission === null) {
        const release = props.getRelease();
        let externalOutcome: IExternalOutcome;
        if (row.externalOutcome === null) {
          externalOutcome = await runWorkerPromise(
            requestInvocation(release, work),
          );
          db.update(invocationDbConfig.schema.externalInvocations)
            .set({
              externalOutcome: Schema.encodeSync(
                invocationFields.externalOutcome,
              )(externalOutcome),
              status: 'observed',
            })
            .where(position)
            .run();
        } else {
          externalOutcome = row.externalOutcome;
        }
        const mapped = await runWorkerPromise(
          provideReleaseLayer(
            release,
            buildExternalContinuation(release, { ...work, externalOutcome }),
          ),
        );
        const { failure, ...continuation } = mapped;
        const parent =
          'parentServiceIndex' in work
            ? { parentServiceIndex: work.parentServiceIndex }
            : { parentAggregateIndex: work.parentAggregateIndex };
        submission = Schema.decodeUnknownSync(props.submission)({
          ...parent,
          parentCommandId: work.parentCommandId,
          operationIndex: work.operationIndex,
          command: {
            ...props.destination,
            ...continuation,
            kind: 'system',
          },
          failure,
        });
        db.update(invocationDbConfig.schema.externalInvocations)
          .set({
            submission: Schema.encodeSync(submissionField)(submission),
            status: 'submitting',
          })
          .where(position)
          .run();
      } else {
        submission = Schema.decodeUnknownSync(props.submission)(row.submission);
      }

      const decodeAcknowledgement = Schema.decodeUnknownEffect(
        props.acknowledgementSchema(submission),
        { onExcessProperty: 'error' },
      );
      const reply = await Effect.runPromise(
        readRpcEnvelope(await props.admit(submission)).pipe(
          Effect.flatMap(decodeAcknowledgement),
          mapParseError({
            code: 'external-continuation-acknowledgement-invalid',
            prefix: 'Invalid external continuation acknowledgement',
          }),
          Effect.result,
        ),
      );
      if (reply._tag === 'Failure') {
        if (reply.failure.code !== 'external-continuation-content-conflict') {
          throw new Error(reply.failure.message);
        }
        db.update(invocationDbConfig.schema.externalInvocations)
          .set({
            status: 'conflict',
            conflict: Schema.encodeSync(invocationFields.conflict)(
              reply.failure,
            ),
          })
          .where(position)
          .run();
      } else {
        db.delete(invocationDbConfig.schema.externalInvocations)
          .where(position)
          .run();
      }
    } finally {
      live.delete(enqueueIndex);
      await Effect.runPromise(releaseIfIdle);
    }
  }

  const recover = Effect.gen(function* () {
    const work = pending().all();
    if (work.length === 0) return yield* releaseIfIdle;
    yield* recoveryRegistry.hold(recoveryName);
    for (const { enqueueIndex } of work) {
      if (!live.has(enqueueIndex)) props.background(run(enqueueIndex));
    }
  });
  recoveryRegistry.register(recoveryName, recover);

  const enqueueInvocation = Effect.fn('VersionRepo.enqueueInvocation')(
    function* (input: WORK) {
      const work = yield* Schema.decodeUnknownEffect(props.assignment)(input, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'external-invocation-invalid',
          prefix: 'Invalid external invocation',
        }),
      );
      const acknowledgedEnqueueIndex =
        db
          .select()
          .from(invocationDbConfig.schema.externalInvocationProgress)
          .get()?.acknowledgedEnqueueIndex ?? 0;
      if (work.enqueueIndex <= acknowledgedEnqueueIndex) {
        return { acknowledgedEnqueueIndex };
      }
      if (work.enqueueIndex !== acknowledgedEnqueueIndex + 1) {
        return yield* makeZerospinError('external-invocation-enqueue-gap');
      }
      yield* recoveryRegistry.hold(recoveryName);
      yield* enqueueInvocationTx(db, work);
      props.background(run(work.enqueueIndex));
      return { acknowledgedEnqueueIndex: work.enqueueIndex };
    },
    scheduling.withPermits(1),
  );
  const inspectInvocation = Effect.fn('VersionRepo.inspectInvocation')(
    function* (input: IExternalOperationPosition) {
      const position = yield* Schema.decodeUnknownEffect(
        ExternalOperationPositionSchema,
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'external-invocation-invalid',
          prefix: 'Invalid external operation position',
        }),
      );
      const acknowledgedEnqueueIndex =
        db
          .select()
          .from(invocationDbConfig.schema.externalInvocationProgress)
          .get()?.acknowledgedEnqueueIndex ?? 0;
      const row = db
        .select()
        .from(invocationDbConfig.schema.externalInvocations)
        .where(
          externalOperationAt(
            invocationDbConfig.schema.externalInvocations,
            position,
          ),
        )
        .get();
      const invocation = row
        ? {
            ...position,
            enqueueIndex: row.enqueueIndex,
            status: Schema.decodeUnknownSync(InvocationStatus)(row.status),
            submission: Schema.decodeSync(submissionField)(row.submission),
            conflict: Schema.decodeSync(invocationFields.conflict)(
              row.conflict,
            ),
          }
        : null;
      return { acknowledgedEnqueueIndex, invocation };
    },
  );
  const inspectPendingInvocations = Effect.fn(
    'VersionRepo.inspectPendingInvocations',
  )(function* () {
    const rows = db
      .select({
        parentCommandId:
          invocationDbConfig.schema.externalInvocations.parentCommandId,
        operationIndex:
          invocationDbConfig.schema.externalInvocations.operationIndex,
        enqueueIndex:
          invocationDbConfig.schema.externalInvocations.enqueueIndex,
        step: invocationDbConfig.schema.externalInvocations.status,
        conflict: invocationDbConfig.schema.externalInvocations.conflict,
      })
      .from(invocationDbConfig.schema.externalInvocations)
      .orderBy(invocationDbConfig.schema.externalInvocations.enqueueIndex)
      .all();
    const steps = yield* Schema.decodeUnknownEffect(PendingInvocationSteps)(
      rows,
    ).pipe(
      mapParseError({
        code: 'external-invocation-invalid',
        prefix: 'Invalid pending invocation',
      }),
    );
    return steps.map(({ conflict, ...step }) =>
      conflict === null ? step : { ...step, conflict },
    );
  });

  return {
    enqueueInvocation,
    recover,
    inspectInvocation,
    inspectPendingInvocations,
  };
}
