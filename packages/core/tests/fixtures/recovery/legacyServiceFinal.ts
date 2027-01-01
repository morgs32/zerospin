/* oxlint-disable typescript/no-explicit-any -- Effect Schema encoded types are invariant. */
import {
  BrowserCommandSchema,
  type IBrowserCommand,
} from '@zerospin/core/contracts/BrowserCommandSchema';
import {
  CommandOutcomeSchema,
  type ICommandOutcome,
} from '@zerospin/core/contracts/CommandOutcomeSchema';
import { ActorDeltaSchema } from '@zerospin/core/models/ActorDeltaSchema';
import { readServiceExecution } from '@zerospin/core/ServiceNode/readServiceNodeRecord';
import type { IServiceNodeCommandRow } from '@zerospin/core/ServiceNode/ServiceNode';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

const positiveIndexSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
const DispositionChainHashSchema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);
export type IServiceExposedCommand = IBrowserCommand &
  Readonly<{
    outcome?: ICommandOutcome;
    serviceIndex: number;
    dispositionChainHash: string;
  }>;

export const ServiceExposedCommandSchema = Schema.fieldsAssign({
  outcome: Schema.optionalKey(CommandOutcomeSchema),
  serviceIndex: positiveIndexSchema,
  dispositionChainHash: DispositionChainHashSchema,
})(BrowserCommandSchema) satisfies Schema.Codec<IServiceExposedCommand, any>;

export function readServiceFinalCommand(
  row: IServiceNodeCommandRow,
  nodeId: string,
): IServiceExposedCommand & Readonly<{ nodeId: string; nodeIndex: number }> {
  if (
    row.id === null ||
    row.sessionId !== null ||
    row.sessionIndex !== null ||
    !Number.isSafeInteger(row.nodeIndex) ||
    row.nodeIndex < 1 ||
    row.serviceIndex === null ||
    !Number.isSafeInteger(row.serviceIndex) ||
    row.serviceIndex < 1 ||
    row.dispositionChainHash === null ||
    row.exposedDelta === null ||
    row.pushIndex !== null ||
    row.payload !== null ||
    row.stagingOutcome !== null ||
    readServiceExecution(row) !== null
  ) {
    throw makeZerospinError({ code: 'node-command-final-missing' });
  }
  return {
    nodeId,
    nodeIndex: row.nodeIndex,
    id: row.id,
    commandName: row.commandName,
    delta: Schema.decodeUnknownSync(ActorDeltaSchema)(row.exposedDelta),
    failure: Schema.decodeUnknownSync(BrowserCommandSchema.fields.failure)(
      row.failure,
    ),
    serviceIndex: row.serviceIndex,
    dispositionChainHash: row.dispositionChainHash,
  };
}
