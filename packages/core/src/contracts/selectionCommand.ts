import * as Schema from 'effect/Schema';

import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import {
  aggregateDeclarations,
  serviceDeclarations,
} from '../declaration/subscriptions.ts';
import { SelectionBindingSchema } from '../models/selectionBinding.ts';
import {
  isSelectionCommand,
  selectionCommandName,
} from '../models/selectionInput.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import type { IAggregateCommand, IServiceCommand } from './types.ts';

const isSelectionPayload = Schema.is(
  Schema.Struct({
    binding: SelectionBindingSchema,
    input: Schema.Struct({ sourceIndex: Schema.Number }),
  }),
);

// A replay can reach a release with an identically shaped System grant but a
// different source. Only a continuous subscription shares its ancestor's input.
export function supportsAggregateInput(
  release: IAnyAggregateRelease,
  command: IAggregateCommand,
  payload: unknown,
) {
  if (command.kind !== 'actor' || command.origin !== 'selection') {
    return !isSelectionCommand(command.commandName);
  }
  if (!isSelectionPayload(payload)) return false;
  const { binding, input } = payload;
  const declarations = aggregateDeclarations.get(release);
  const source = declarations?.sources[binding.namespace];
  return (
    source !== undefined &&
    command.actorName === 'system' &&
    command.sourceIndex === input.sourceIndex &&
    command.commandName === selectionCommandName(binding.namespace) &&
    command.aggregateId === binding.aggregateId &&
    command.aggregateName === binding.aggregateName &&
    command.aggregateVersion === binding.aggregateVersion &&
    command.contractVersion === binding.aggregateVersion &&
    release.contracts[command.commandName]?.version ===
      command.contractVersion &&
    source.service.name === binding.serviceName &&
    source.version === binding.serviceVersion &&
    source.actor.name === binding.actorName &&
    source.actor.version === binding.actorVersion
  );
}

export function supportsServiceInput(
  release: IAnyServiceRelease,
  command: IServiceCommand,
  payload: unknown,
) {
  if (command.kind !== 'actor' || command.origin !== 'selection') {
    return !isSelectionCommand(command.commandName);
  }
  if (!isSelectionPayload(payload)) return false;
  const { binding, input } = payload;
  const declarations = serviceDeclarations.get(release);
  const source = declarations?.sources[binding.namespace];
  return (
    source !== undefined &&
    command.actorName === 'system' &&
    command.sourceIndex === input.sourceIndex &&
    command.commandName === selectionCommandName(binding.namespace) &&
    command.serviceName === binding.serviceName &&
    command.serviceVersion === binding.serviceVersion &&
    command.contractVersion === binding.serviceVersion &&
    release.contracts[command.commandName]?.version ===
      command.contractVersion &&
    source.aggregate.name === binding.aggregateName &&
    source.version === binding.aggregateVersion &&
    source.actor.name === binding.actorName &&
    source.actor.version === binding.actorVersion
  );
}
