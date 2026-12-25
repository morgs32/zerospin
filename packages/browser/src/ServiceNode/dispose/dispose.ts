import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

/** Release the existing attachment and its retained subscription exactly once. */
export const dispose = makeFn('ServiceBrowserSessionApi.dispose')(
  function* (props: { dispose(): Promise<void> }) {
    const { dispose } = props;
    yield* Effect.promise(dispose);
  },
);
