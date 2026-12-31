import { isEqual } from 'es-toolkit';

import type { IServiceCommand } from '../contracts/types.ts';

import { serviceResolutionClaims } from './serviceResolutionClaims.ts';
import type { IServiceExposedCommand } from './types.ts';

/** Ownership stays private in retained metadata; public delivery contains only a browser command. */
export function filterServiceBrowserCommand(
  output: IServiceExposedCommand,
  models: Readonly<Record<string, unknown>>,
  recipient?: {
    claims: Readonly<Record<string, unknown>>;
    sessionName: string;
    actorName: string;
    actorVersion: number;
    nodeId?: string | null;
  },
  owner?:
    | {
        origin: 'session';
        actorName: string;
        actorVersion: number;
        claims: Readonly<Record<string, unknown>>;
        nodeId: string;
        sessionName: string;
        pushIndex: number;
      }
    | { origin: Exclude<IServiceCommand['origin'], 'session'> },
): IServiceExposedCommand {
  const owns =
    recipient !== undefined &&
    owner !== undefined &&
    owner.origin === 'session' &&
    owner.actorName === recipient.actorName &&
    owner.actorVersion === recipient.actorVersion &&
    owner.nodeId === recipient.nodeId &&
    owner.sessionName === recipient.sessionName &&
    recipient.claims.identity !== undefined &&
    isEqual(owner.claims, serviceResolutionClaims(recipient.claims));
  return {
    serviceIndex: output.serviceIndex,
    dispositionChainHash: output.dispositionChainHash,
    id: output.id,
    commandName: output.commandName,
    failure: owns ? output.failure : null,
    ...(owns && { pushIndex: owner.pushIndex }),
    delta: {
      upserted: output.delta.upserted.filter(resource =>
        Object.hasOwn(models, resource.modelName),
      ),
      deleted: output.delta.deleted.filter(resource =>
        Object.hasOwn(models, resource.modelName),
      ),
    },
  };
}
