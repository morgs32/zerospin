import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';

/** The profile fixture's composer can submit the same draft in a fresh command after propagation. */
export function makeOrganizationComposer() {
  let draft = '';
  let feedback = '';
  return {
    get draft() {
      return draft;
    },
    get feedback() {
      return feedback;
    },
    edit: (body: string) => {
      draft = body;
    },
    settle: (outcome: ICommandOutcome) => {
      if (outcome._tag === 'Failure') {
        feedback =
          outcome.failure.code === 'username-required'
            ? 'Your profile is still syncing. Try sending again shortly.'
            : outcome.failure.message;
        return;
      }
      draft = '';
      feedback = '';
    },
  };
}
