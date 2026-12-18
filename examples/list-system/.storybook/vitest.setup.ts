import { expect } from 'storybook/test';
import { afterEach, beforeEach } from 'vitest';

import { storybookUrl } from './storyTestOrigin';

if (window.location.origin !== storybookUrl.origin) {
  throw new Error(
    `Expected the List System story to run at ${storybookUrl.origin}, opened ${window.location.origin}`,
  );
}

let enteredPlay = false;

// Storybook increments assertionCalls on expect(value), before a matcher is used.
function trackMatchers<T extends object>(
  assertion: T,
  onMatcher: () => void,
): T {
  return new Proxy(assertion, {
    get(target, key) {
      const value = Reflect.get(target, key);
      if (
        (key === 'not' || key === 'resolves' || key === 'rejects') &&
        (typeof value === 'function' ||
          (typeof value === 'object' && value !== null))
      ) {
        return trackMatchers(value, onMatcher);
      }
      if (
        typeof value !== 'function' ||
        typeof key !== 'string' ||
        key in Object.prototype
      ) {
        return value;
      }
      return (...args: unknown[]) => {
        onMatcher();
        return Reflect.apply(value, target, args);
      };
    },
  });
}

async function verifyListSystemPlay(
  run: (assert: typeof expect) => Promise<void>,
) {
  enteredPlay = true;
  let ranMatcher = false;
  const trackExpect: ProxyHandler<typeof expect> = {
    apply(target, receiver, args) {
      return trackMatchers(Reflect.apply(target, receiver, args), () => {
        ranMatcher = true;
      });
    },
    get(target, key) {
      if (key === 'soft') {
        return new Proxy(target.soft, { apply: trackExpect.apply });
      }
      return Reflect.get(target, key);
    },
  };
  await run(new Proxy(expect, trackExpect));
  if (!ranMatcher) {
    throw new Error(
      'A standalone play must call a matcher on its supplied expect.',
    );
  }
}

beforeEach(() => {
  enteredPlay = false;
  window.verifyListSystemPlay = verifyListSystemPlay;
});

afterEach(() => {
  delete window.verifyListSystemPlay;
  if (!enteredPlay) {
    throw new Error(
      'A story tagged standalone-test must call standalonePlay in its play function.',
    );
  }
});
