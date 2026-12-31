import { primitives } from '@zerospin/shapes';

/** A finalized publication always has the entire tuple. A Chain can also have pending positions. */
export const commandOutcomeShape = {
  disposition: primitives.text(),
  result: primitives.text(),
  finalizedAt: primitives.integer(),
};
export const pendingCommandOutcomeShape = {
  disposition: primitives.text({ nullable: true }),
  result: primitives.text({ nullable: true }),
  finalizedAt: primitives.integer({ nullable: true }),
};
