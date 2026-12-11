import { expect } from 'storybook/test';

type IStoryPlay = (
  run: (assert: typeof expect) => Promise<void>,
) => Promise<void>;

declare global {
  interface Window {
    verifyListSystemPlay?: IStoryPlay;
  }
}

export function standalonePlay(run: Parameters<IStoryPlay>[0]) {
  return window.verifyListSystemPlay
    ? window.verifyListSystemPlay(run)
    : run(expect);
}
