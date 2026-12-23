import type { INodeStream, INodeSubscriber } from '@zerospin/core/Node/types';

import type { makeNodeCommandInterests } from './makeNodeCommandInterests.ts';

/** Only the current sink can retire interests, even if a reset overlaps an installation. */
export function makeBrowserNodeSubscriber<STREAM extends INodeStream>(
  props: Required<
    Pick<INodeSubscriber<STREAM>, 'sessionId' | 'view' | 'reset'>
  > & {
    interests: ReturnType<typeof makeNodeCommandInterests<STREAM['command']>>;
    isCurrent(): boolean;
    onReset?(): void;
  },
): INodeSubscriber<STREAM> {
  const { sessionId, interests, isCurrent, onReset, reset, view } = props;
  let minimumGeneration = 0;
  return {
    sessionId,
    trackOwnCommand(command) {
      if (isCurrent()) interests.add([command]);
    },
    requests: interests.read,
    async reset(options) {
      if (!isCurrent() || options.generation <= minimumGeneration) return;
      minimumGeneration = options.generation;
      onReset?.();
      if (!options.preservePending) interests.clear();
      await reset(options);
    },
    async view(delivery) {
      if (!isCurrent() || delivery.generation < minimumGeneration) return;
      const result = await view(delivery);
      if (
        result !== 'gap' &&
        isCurrent() &&
        delivery.generation >= minimumGeneration
      ) {
        interests.installed(delivery.commandCoverage);
      }
      return result;
    },
  };
}
