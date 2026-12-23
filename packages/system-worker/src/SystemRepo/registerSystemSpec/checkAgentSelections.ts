import type { ISystemSpec } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

type IAgentSelections = Readonly<
  Record<string, Readonly<Record<string, { readonly agentVersion: number }>>>
>;

/** Retained selections prevent a removed or replaced Agent version from running again. */
export function highestSelectedAgentVersions(
  selections: readonly IAgentSelections[],
) {
  const owners = new Map<string, Map<string, number>>();
  for (const selection of selections) {
    mapValues(selection, (agents, ownerName) => {
      const versions = owners.get(ownerName) ?? new Map<string, number>();
      mapValues(agents, ({ agentVersion }, agentName) => {
        versions.set(
          agentName,
          Math.max(versions.get(agentName) ?? 0, agentVersion),
        );
      });
      owners.set(ownerName, versions);
    });
  }
  return owners;
}

const checkSelections = Effect.fn('SystemRepo.checkOwnerAgentSelections')(
  function* (
    candidate: IAgentSelections,
    incumbent: IAgentSelections | undefined,
    retained: readonly IAgentSelections[],
  ) {
    const highestVersions = highestSelectedAgentVersions(retained);
    yield* Effect.all(
      mapValues(candidate, (agents, ownerName) =>
        Effect.all(
          mapValues(agents, ({ agentVersion }, agentName) => {
            if (
              incumbent?.[ownerName]?.[agentName]?.agentVersion === agentVersion
            ) {
              return Effect.void;
            }
            const highest = highestVersions.get(ownerName)?.get(agentName);
            if (highest === undefined || agentVersion > highest) {
              return Effect.void;
            }
            return Effect.fail(
              makeZerospinError({
                code: 'system-spec-version-mismatch',
                message: `Cannot select ${ownerName}/${agentName}@${agentVersion}. Selecting a new Agent installation requires a version above ${highest}.`,
              }),
            );
          }),
          { discard: true },
        ),
      ),
      { discard: true },
    );
  },
);

export const checkAgentSelections = Effect.fn(
  'SystemRepo.checkAgentSelections',
)(function* (
  candidate: ISystemSpec,
  retained: readonly ISystemSpec[],
  currentHash: string | undefined,
) {
  const incumbent = retained.find(spec => spec.hash === currentHash);
  if (!incumbent && (retained.length || currentHash !== undefined)) {
    return yield* makeZerospinError({
      code: 'system-spec-invalid',
      message: 'The retained catalog does not identify its current SystemSpec.',
    });
  }
  if (incumbent?.hash === candidate.hash) return incumbent;
  yield* checkSelections(
    candidate.aggregateAgents,
    incumbent?.aggregateAgents,
    retained.map(spec => spec.aggregateAgents),
  );
  yield* checkSelections(
    candidate.serviceAgents,
    incumbent?.serviceAgents,
    retained.map(spec => spec.serviceAgents),
  );
  return incumbent;
});
