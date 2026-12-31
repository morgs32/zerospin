import {
  isPrivateSubscriptionCommandName,
  isSelectionCommand,
  type IPrivateSubscriptionCommandName,
  type ISelectionCommandName,
} from '../models/selectionInput.ts';

export type IReservedTrustedCommandName =
  | ISelectionCommandName
  | IPrivateSubscriptionCommandName
  | 'actors'
  | 'queries';

/** Addressed command methods share the API with Actor and query namespaces. */
export function isTrustedCommandName(name: string) {
  return (
    name !== 'actors' &&
    name !== 'queries' &&
    !isSelectionCommand(name) &&
    !isPrivateSubscriptionCommandName(name)
  );
}
