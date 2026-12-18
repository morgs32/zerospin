import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import type { AggregateAgentProjectionKeySchema } from '@zerospin/system-worker/AggregateAgentVersionRepo/aggregateAgentVersionRepoName';
import type { ServiceAgentProjectionKeySchema } from '@zerospin/system-worker/ServiceAgentVersionRepo/serviceAgentVersionRepoName';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

/** A due wake must observe selected changes through the owner's already published position. */
export const readPublishedOwnerIndex = Effect.fn(
  'AgentNode.readPublishedOwnerIndex',
)(function* <E, R>(
  key:
    | typeof AggregateAgentProjectionKeySchema.Type
    | typeof ServiceAgentProjectionKeySchema.Type,
  acquireOwner: Effect.Effect<
    {
      getEvaluatedCommandPage(props: {
        afterIndex: number;
        maxIndex: number;
      }): PromiseLike<
        Parameters<
          typeof readRpcEnvelope<{ lastIndex: number }, IZerospinErrorJson>
        >[0]
      >;
    },
    E,
    R
  >,
) {
  const issuer = env.ZEROSPIN_AGENT_OWNER;
  const position = { afterIndex: 0, maxIndex: 0 } as const;
  const envelope = issuer
    ? yield* Effect.promise(async () => {
        using host = await issuer.openOwner();
        using chain =
          'aggregateName' in key
            ? await host.getAggregateVersionChain(key)
            : await host.getServiceVersionChain(key);
        return await chain.getEvaluatedCommandPage(position);
      })
    : yield* acquireOwner.pipe(
        Effect.flatMap(owner =>
          Effect.promise(() => owner.getEvaluatedCommandPage(position)),
        ),
      );
  const page = yield* readRpcEnvelope(envelope);
  return page.lastIndex;
});
