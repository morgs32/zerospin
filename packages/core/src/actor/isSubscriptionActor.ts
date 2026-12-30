type IActor = {
  name: string;
  exposedModels?: object;
  authentication?: unknown;
  session?: unknown;
  authorize?: unknown;
  accessSchema?: unknown;
  aggregateApis?: unknown;
  identityBindings?: unknown;
  contracts: object;
  deprecated: { contracts: object };
  guards: object;
  subscribable?: true;
};

/** A background selection has only the verified Aggregate ID. It cannot
 * supply an end user's identity or stand in for a Session authorization. */
export function isBackgroundActor<ACTOR extends IActor>(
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
    actor.accessSchema === undefined &&
    !actor.aggregateApis &&
    !actor.identityBindings &&
    !Object.keys(actor.contracts).length &&
    !Object.keys(actor.deprecated.contracts).length &&
    !Object.keys(actor.guards).length
  );
}

export function isSubscriptionActor<ACTOR extends IActor>(
  actor: ACTOR | undefined,
): actor is ACTOR & {
  readonly subscribable: true;
  readonly exposedModels: NonNullable<ACTOR['exposedModels']>;
} {
  return actor?.subscribable === true && isBackgroundActor(actor);
}

/** A subscriber may publish its own models. Relaying a selection would
 * attribute another owner's rows and resource IDs to the intermediate Actor. */
export function checkSubscriptionPublishers(
  actors: readonly IActor[],
  isSubscribed: (name: string) => boolean,
) {
  for (const actor of actors) {
    if (!isSubscriptionActor(actor)) continue;
    const name = Object.keys(actor.exposedModels).find(isSubscribed);
    if (name !== undefined) {
      return `Actor ${actor.name} cannot republish subscribed model ${name}`;
    }
  }
  return true;
}
