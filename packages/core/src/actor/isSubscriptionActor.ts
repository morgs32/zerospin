/** A background selection has only the verified Aggregate ID. It cannot
 * supply an end user's identity or stand in for a Session authorization. */
export function isSubscriptionActor<
  ACTOR extends {
    name: string;
    exposedModels?: object;
    authentication?: unknown;
    session?: unknown;
    authorize?: unknown;
    accessSchema?: unknown;
    accessJsonSchema?: unknown;
    aggregateApis?: unknown;
    identityBindings?: unknown;
    contracts: object;
    deprecated: { contracts: object };
    guards: object;
  },
>(
  actor: ACTOR | undefined,
): actor is ACTOR & {
  readonly exposedModels: NonNullable<ACTOR['exposedModels']>;
} {
  return (
    actor !== undefined &&
    actor.name !== 'system' &&
    actor.exposedModels !== undefined &&
    Object.keys(actor.exposedModels).length > 0 &&
    !actor.authentication &&
    !actor.session &&
    !actor.authorize &&
    !actor.accessSchema &&
    !actor.accessJsonSchema &&
    !actor.aggregateApis &&
    !actor.identityBindings &&
    !Object.keys(actor.contracts).length &&
    !Object.keys(actor.deprecated.contracts).length &&
    !Object.keys(actor.guards).length
  );
}
