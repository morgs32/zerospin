import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { buildExternalContinuation } from '@zerospin/core/contracts/externalExecution/buildExternalContinuation';
import { executeExternalRequest } from '@zerospin/core/contracts/externalExecution/executeExternalRequest';
import { makeExternalOutcome } from '@zerospin/core/contracts/externalExecution/makeExternalOutcome';
import {
  ExternalOutcomeSchema,
  type IExternalOutcome,
} from '@zerospin/core/contracts/ExternalOutcomeSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { provideReleaseLayer } from '@zerospin/core/execution/provideReleaseLayer';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import {
  makeZerospinError,
  mapParseError,
  PublicFailureSchema,
  type IZerospinErrorJson,
} from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import { eq, ne } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schema from 'effect/Schema';
import * as Semaphore from 'effect/Semaphore';

import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { runWorkerPromise } from '../workerConfiguration/workerConfiguration.js';

import { invocationDbConfig } from './invocationDbConfig.js';
import {
  type AggregateInvocation,
  type ServiceInvocation,
  InvocationStatus,
  ExternalCommandId,
} from './invocationStorage.js';
import { readExternalServiceApi } from './readExternalServiceApi.js';
import { resolveWorkContract } from './resolveWorkContract.js';

type IAssignment =
  | typeof ServiceInvocation.Type
  | typeof AggregateInvocation.Type;
type IRelease = IAnyAggregateRelease | IAnyServiceRelease;

const OutcomeJson = Schema.fromJsonString(ExternalOutcomeSchema);
const recoveryName = 'externalInvocations';

const claimInvocationTx = makeTx('VersionRepo.claimInvocation')(function* (
  tx: ITx<typeof invocationDbConfig>,
  id: string,
) {
  const position = eq(
    invocationDbConfig.schema.externalInvocations.externalCommandId,
    id,
  );
  const claim = tx
    .select()
    .from(invocationDbConfig.schema.externalInvocations)
    .where(position)
    .get();
  if (claim?.status === 'queued')
    tx.update(invocationDbConfig.schema.externalInvocations)
      .set({ status: 'running' })
      .where(position)
      .run();
  return claim;
});

const enqueueInvocationTx = makeTx('VersionRepo.enqueueInvocation')(function* (
  tx: ITx<typeof invocationDbConfig>,
  work: IAssignment,
  assignment: string,
) {
  tx.insert(invocationDbConfig.schema.externalInvocations)
    .values({
      enqueueIndex: work.enqueueIndex,
      externalCommandId: work.externalCommandId,
      assignment,
      status: 'queued',
    })
    .run();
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
  if (!contract.external)
    return yield* makeZerospinError(
      'external-operation-definition-unavailable',
    );
  const payload = yield* Schema.decodeUnknownEffect(
    makeShapeCodecs(contract.payload).portableCompleteCodec,
  )(assignment.payload, { onExcessProperty: 'error' });
  const exit = yield* provideReleaseLayer(
    release,
    Effect.exit(
      executeExternalRequest({
        external: contract.external,
        payload,
        readServiceApi: readExternalServiceApi(assignment.externalContractName),
      }),
    ),
  );
  if (Exit.isFailure(exit) && Cause.hasInterrupts(exit.cause))
    return yield* Effect.failCause(exit.cause);
  return makeExternalOutcome(exit, new Date());
});

/** A single version Repo owns its enqueue cursor, live requests and unacknowledged deliveries. */
export function makeInvocationRunner<
  WORK extends IAssignment,
  SUBMISSION,
>(props: {
  db: IDb;
  recoveryRegistry: IRecoveryRegistry;
  background(promise: Promise<void>): void;
  getRelease(): IRelease;
  assignment: Schema.Codec<WORK, WORK>;
  submission: Schema.Codec<SUBMISSION, SUBMISSION>;
  destination:
    | { serviceName: string; serviceVersion: number }
    | { aggregateName: string; aggregateVersion: number; aggregateId: string };
  admit(
    submission: SUBMISSION,
  ): Promise<
    | { _tag: 'Success'; success: unknown }
    | { _tag: 'Failure'; failure: IZerospinErrorJson }
  >;
}) {
  const { db, recoveryRegistry } = props;
  const scheduling = Semaphore.makeUnsafe(1);
  const live = new Set<string>();
  const AssignmentJson = Schema.fromJsonString(props.assignment);
  const SubmissionJson = Schema.fromJsonString(props.submission);
  const pending = () =>
    db
      .select({
        id: invocationDbConfig.schema.externalInvocations.externalCommandId,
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

  async function run(id: string): Promise<void> {
    if (live.has(id)) return;
    live.add(id);
    try {
      const position = eq(
        invocationDbConfig.schema.externalInvocations.externalCommandId,
        id,
      );
      const row = await Effect.runPromise(claimInvocationTx(db, id));
      if (!row || row.status === 'conflict') return;
      const work = Schema.decodeUnknownSync(AssignmentJson)(row.assignment);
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
              externalOutcome: Schema.encodeSync(OutcomeJson)(externalOutcome),
              status: 'observed',
            })
            .where(position)
            .run();
        } else {
          externalOutcome = Schema.decodeUnknownSync(OutcomeJson)(
            row.externalOutcome,
          );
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
          command: {
            ...props.destination,
            ...continuation,
            kind: 'system',
            id: work.externalCommandId,
          },
          failure,
        });
        db.update(invocationDbConfig.schema.externalInvocations)
          .set({
            submission: Schema.encodeSync(SubmissionJson)(submission),
            status: 'submitting',
          })
          .where(position)
          .run();
      } else {
        submission = Schema.decodeUnknownSync(SubmissionJson)(row.submission);
      }

      const reply = await props.admit(submission);
      if (reply._tag === 'Failure') {
        if (reply.failure.code !== 'external-continuation-content-conflict')
          throw new Error(reply.failure.message);
        db.update(invocationDbConfig.schema.externalInvocations)
          .set({ status: 'conflict', conflict: JSON.stringify(reply.failure) })
          .where(position)
          .run();
      } else {
        db.delete(invocationDbConfig.schema.externalInvocations)
          .where(position)
          .run();
      }
    } finally {
      live.delete(id);
      await Effect.runPromise(releaseIfIdle);
    }
  }

  const recover = Effect.gen(function* () {
    const work = pending().all();
    if (work.length === 0) return yield* releaseIfIdle;
    yield* recoveryRegistry.hold(recoveryName);
    for (const { id } of work) {
      if (!live.has(id)) props.background(run(id));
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
      if (work.enqueueIndex <= acknowledgedEnqueueIndex)
        return { acknowledgedEnqueueIndex };
      if (work.enqueueIndex !== acknowledgedEnqueueIndex + 1)
        return yield* makeZerospinError('external-invocation-enqueue-gap');
      yield* recoveryRegistry.hold(recoveryName);
      const assignment = Schema.encodeSync(AssignmentJson)(work);
      yield* enqueueInvocationTx(db, work, assignment);
      props.background(run(work.externalCommandId));
      return { acknowledgedEnqueueIndex: work.enqueueIndex };
    },
    scheduling.withPermits(1),
  );
  const inspectInvocation = Effect.fn('VersionRepo.inspectInvocation')(
    function* (id: string) {
      const externalCommandId = yield* Schema.decodeUnknownEffect(
        ExternalCommandId,
      )(id).pipe(
        mapParseError({
          code: 'external-invocation-invalid',
          prefix: 'Invalid external command ID',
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
          eq(
            invocationDbConfig.schema.externalInvocations.externalCommandId,
            externalCommandId,
          ),
        )
        .get();
      const invocation = row
        ? {
            externalCommandId,
            enqueueIndex: row.enqueueIndex,
            status: Schema.decodeUnknownSync(InvocationStatus)(row.status),
            conflict:
              row.conflict === null
                ? null
                : Schema.decodeUnknownSync(
                    Schema.fromJsonString(PublicFailureSchema),
                  )(row.conflict),
          }
        : null;
      return { acknowledgedEnqueueIndex, invocation };
    },
  );
  return { enqueueInvocation, recover, inspectInvocation };
}
