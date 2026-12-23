import { expect } from 'storybook/test';
import { beforeEach } from 'vitest';

import { storybookUrl } from './storyTestOrigin';

if (window.location.origin !== storybookUrl.origin) {
  throw new Error(
    `Expected the List System story to run at ${storybookUrl.origin}, opened ${window.location.origin}`,
  );
}

beforeEach(() => {
  let enteredPlay = false;
  window.verifyListSystemPlay = async run => {
    enteredPlay = true;
    let ranMatcher = false;
    // Storybook increments assertionCalls on bare expect(value), before a matcher runs.
    const matchers: ProxyHandler<object> = {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (key === 'not' || key === 'resolves' || key === 'rejects') {
          return new Proxy(value, matchers);
        }
        if (
          typeof value !== 'function' ||
          typeof key !== 'string' ||
          key in Object.prototype
        ) {
          return value;
        }
        return (...args: unknown[]) => {
          ranMatcher = true;
          return Reflect.apply(value, target, args);
        };
      },
    };
    const calls: ProxyHandler<typeof expect> = {
      apply(target, receiver, args) {
        return new Proxy(Reflect.apply(target, receiver, args), matchers);
      },
      get(target, key) {
        return key === 'soft'
          ? new Proxy(target.soft, { apply: calls.apply })
          : Reflect.get(target, key);
      },
    };
    await run(new Proxy(expect, calls));
    if (!ranMatcher) {
      throw new Error(
        'A standalone play must call a matcher on its supplied expect.',
      );
    }
  };
  return () => {
    delete window.verifyListSystemPlay;
    if (!enteredPlay) {
      throw new Error(
        'A story tagged standalone-test must call standalonePlay in its play function.',
      );
    }
  };
});
