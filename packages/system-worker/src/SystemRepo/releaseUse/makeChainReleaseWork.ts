import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson, PublicFailureSchema } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

export interface IChainWorkStep {
  step: string;
  commandId?: string | undefined;
  operationIndex?: number | undefined;
  externalCommandId?: string | undefined;
  executorRepoName?: string | undefined;
  destinationAggregateId?: string | undefined;
  enqueueIndex?: number | undefined;
  serviceIndex?: number | undefined;
  aggregateIndex?: number | undefined;
  conflict?: typeof PublicFailureSchema.Type | undefined;
}

interface IChainReleaseUse {
  registrationId: string;
  grant: Promise<IRpcEnvelope<void, IZerospinErrorJson>> | undefined;
  admissions: Set<IChainWorkStep>;
  admissionRevision: number;
}

export function makeChainReleaseWork<E, R>(props: {
  repoType: 'AggregateChain' | 'ServiceChain';
  repoName: string;
  durableObjectId: string;
  release: (version: number) => IOwnerRelease;
  inspectWork: (
    version: number,
  ) => Effect.Effect<readonly IChainWorkStep[], E, R>;
}) {
  const { repoType, repoName, durableObjectId, release, inspectWork } = props;
  const uses = new Map<number, IChainReleaseUse>();

  const admission = Effect.fn('Chain.admission')(function* (
    version: number,
    commandId?: string,
  ) {
    const step: IChainWorkStep = {
      step: 'admission-in-progress',
      ...(commandId === undefined ? {} : { commandId }),
    };
    const use = yield* Effect.acquireRelease(
      Effect.sync(() => {
        let current = uses.get(version);
        if (!current) {
          const registrationId = crypto.randomUUID();
          const grant = env.SYSTEM_REPO.getByName('system').registerReleaseUse({
            release: release(version),
            repoType,
            repoName,
            durableObjectId,
            registrationId,
          });
          current = {
            registrationId,
            grant,
            admissions: new Set(),
            admissionRevision: 0,
          };
          uses.set(version, current);
        }
        current.admissions.add(step);
        return current;
      }),
      current =>
        Effect.sync(() => {
          current.admissions.delete(step);
          current.admissionRevision++;
          // The final waiter can disconnect before the catalog replies. A
          // retry then obtains its own acknowledgement, even if that RPC failed.
          if (
            current.grant &&
            !current.admissions.size &&
            uses.get(version) === current
          ) {
            uses.delete(version);
          }
        }),
    );
    const grant = use.grant;
    if (grant) {
      yield* Effect.promise(() => grant).pipe(
        Effect.flatMap(readRpcEnvelope),
        Effect.tapCause(cause =>
          Effect.sync(() => {
            if (!Cause.hasInterruptsOnly(cause) && uses.get(version) === use) {
              uses.delete(version);
            }
          }),
        ),
      );
      use.grant = undefined;
    }
  });

  const inspect = Effect.fn('Chain.inspectReleaseWork')(function* (
    version: number,
    registrationId: string,
  ) {
    const current = uses.get(version);
    const use =
      current?.registrationId === registrationId ? current : undefined;
    // A cold activation still owns the Chain's durable work. Inspect it even
    // when the registration came from an earlier activation.
    while (true) {
      const revision = use?.admissionRevision;
      const work = yield* inspectWork(version);
      if (use?.admissions.size) {
        return { durableObjectId, work: [...use.admissions, ...work] };
      }
      if (work.length || !use || uses.get(version) !== use) {
        return { durableObjectId, work };
      }
      // An entire admission may have committed during the executor RPC. Its
      // scoped marker has already gone, but its durable work needs a new read.
      if (revision !== use.admissionRevision) continue;
      uses.delete(version);
      return { durableObjectId, work };
    }
  });

  return { admission, inspect };
}
