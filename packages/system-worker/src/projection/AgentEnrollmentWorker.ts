import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type { AggregateAgentProjectionKeySchema } from '../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  getAggregateAgentVersionChain,
  getAggregateAgentVersionRepo,
  getAggregateVersionChain,
  getServiceAgentVersionChain,
  getServiceAgentVersionRepo,
  getServiceVersionChain,
} from '../ownerOperations/releaseRepoNamespaces.js';
import { makeWorkerRpcEnvelope } from '../runWorkerInvocation/runWorkerInvocation.js';
import type { ServiceAgentProjectionKeySchema } from '../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';

type IEnrollmentReply = Promise<IRpcEnvelope<boolean, IZerospinErrorJson>>;

/** Drive one page and finalize its inclusive checkpoint from outside each participating Durable Object. */
const advanceEnrollment = Effect.fn('AgentWorker.advanceEnrollment')(
  function* (props: {
    agent: { agentName: string; agentVersion: number };
    projection: ReturnType<
      typeof getAggregateAgentVersionRepo | typeof getServiceAgentVersionRepo
    >;
    owner: ReturnType<
      typeof getAggregateVersionRepo | typeof getServiceVersionRepo
    >;
    history: ReturnType<
      typeof getAggregateAgentVersionChain | typeof getServiceAgentVersionChain
    >;
    source: ReturnType<
      typeof getAggregateVersionChain | typeof getServiceVersionChain
    >;
  }) {
    const projection = yield* props.projection;
    const progress = yield* Effect.promise(() =>
      projection.readImportProgress(),
    );
    if (progress.acknowledged) return true;
    let checkpoint = progress.checkpoint;
    if (checkpoint === null) {
      const owner = yield* props.owner;
      const page = yield* Effect.promise(() =>
        owner.readPage(progress.cursor),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      checkpoint = yield* Effect.promise(() =>
        projection.importOwnerPage(progress.cursor, page),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      if (checkpoint === null) return false;
    }
    const history = yield* props.history;
    yield* Effect.promise(() => history.initializeCheckpoint(checkpoint)).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    const source = yield* props.source;
    yield* Effect.promise(() =>
      source.enrollAgentFromImportedCheckpoint({
        agentName: props.agent.agentName,
        agentVersion: props.agent.agentVersion,
        checkpoint,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    return true;
  },
);

export class AgentEnrollmentWorker extends WorkerEntrypoint<Cloudflare.Env> {
  override fetch(): Response {
    return new Response(null, { status: 404 });
  }

  advanceAggregateAgentEnrollment(
    key: typeof AggregateAgentProjectionKeySchema.Type,
  ): IEnrollmentReply {
    return Effect.runPromise(
      makeWorkerRpcEnvelope(
        advanceEnrollment({
          agent: key,
          projection: getAggregateAgentVersionRepo({ key }),
          owner: getAggregateVersionRepo({ key }),
          history: getAggregateAgentVersionChain({ key }),
          source: getAggregateVersionChain({ key }),
        }),
      ),
    );
  }

  advanceServiceAgentEnrollment(
    key: typeof ServiceAgentProjectionKeySchema.Type,
  ): IEnrollmentReply {
    return Effect.runPromise(
      makeWorkerRpcEnvelope(
        advanceEnrollment({
          agent: key,
          projection: getServiceAgentVersionRepo({ key }),
          owner: getServiceVersionRepo({ key }),
          history: getServiceAgentVersionChain({ key }),
          source: getServiceVersionChain({ key }),
        }),
      ),
    );
  }
}
