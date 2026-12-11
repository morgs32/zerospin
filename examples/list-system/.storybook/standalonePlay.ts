import { expect } from 'storybook/test';

export function standalonePlay(run: (assert: typeof expect) => Promise<void>) {
  return run(expect);
}
