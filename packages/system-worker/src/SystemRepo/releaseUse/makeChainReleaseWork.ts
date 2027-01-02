import type { IOwnerRelease } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { PublicFailureSchema } from '@zerospin/error';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

export interface IChainWorkStep {
  step: string;
  commandId?: string | undefined;
  parentCommandId?: string | undefined;
  operationIndex?: number | undefined;
  executorRepoName?: string | undefined;
  destinationAggregateId?: string | undefined;
  enqueueIndex?: number | undefined;
  serviceIndex?: number | undefined;
  aggregateIndex?: number | undefined;
  conflict?: typeof PublicFailureSchema.Type | undefined;
}

interface IChainReleaseUse {
  registrationId: string;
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

  const register = Effect.fn('Chain.trackReleaseWork')(function* (props: {
    version: number;
    admittedBy?: IOwnerRelease;
  }) {
    const { version, admittedBy } = props;
    const step: IChainWorkStep = { step: 'admission-in-progress' };
    const use = yield* Effect.acquireRelease(
      Effect.sync(() => {
        let current = uses.get(version);
        if (!current) {
          current = {
            registrationId: crypto.randomUUID(),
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
        }),
    );
    // A registration identifies an inspection generation. Obtain fresh
    // authority for each admission because SystemRepo may have fenced it.
    const registration = {
      release: release(version),
      repoType,
      repoName,
      durableObjectId,
      registrationId: use.registrationId,
    };
    const repo = env.SYSTEM_REPO.getByName('system');
    yield* Effect.promise(() =>
      admittedBy
        ? repo.registerChainDrain(registration, admittedBy)
        : repo.registerReleaseUse(registration),
    ).pipe(Effect.flatMap(readRpcEnvelope));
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

  return {
    admission: (version: number) => register({ version }),
    drain: (version: number, admittedBy = release(version)) =>
      register({ version, admittedBy }),
    inspect,
  };
}
