import {
  isPrivateSubscriptionCommandName,
  type IPrivateSubscriptionCommandName,
} from '../models/selectionInput.ts';

export type IReservedTrustedCommandName =
  | IPrivateSubscriptionCommandName
  | 'actors'
  | 'queries';

/** Addressed command methods share the API with Actor and query namespaces. */
export function isTrustedCommandName(name: string) {
  return (
    name !== 'actors' &&
    name !== 'queries' &&
    !isPrivateSubscriptionCommandName(name)
  );
}
