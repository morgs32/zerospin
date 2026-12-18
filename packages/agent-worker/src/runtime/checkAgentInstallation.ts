import { makeZerospinError } from '@zerospin/error';
import type { IExpectedAgentInstallation } from '@zerospin/system-worker/agentNodeRepo/agentNodeRuntimeTypes';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

/** Hosted Nodes have immutable pins checked at startup. Self-hosted selections may change while warm. */
export const checkAgentInstallation = Effect.fn(
  'AgentNodeRepo.checkAgentInstallation',
)(function* (props: {
  agentName: string;
  installation: IExpectedAgentInstallation;
  readSelections: () => Promise<
    readonly (IExpectedAgentInstallation & { agentName: string })[]
  >;
}) {
  const { agentName, installation, readSelections } = props;
  if (env.ZEROSPIN_HOSTED_REGISTRATION || !installation) return;
  const selections = yield* Effect.promise(readSelections);
  const selected = selections.find(
    selection => selection.agentName === agentName,
  );
  if (!selected) return installation.agentVersion;
  if (!isEqual(selected, { agentName, ...installation })) {
    return yield* makeZerospinError('agent-node-deployment-pending');
  }
  return undefined;
});
