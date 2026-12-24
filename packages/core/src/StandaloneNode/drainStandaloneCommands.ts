import { makeFn } from '@zerospin/logger';

import { executeStandaloneCommand } from './executeStandaloneCommand.ts';
import { executeStandaloneNext } from './executeStandaloneNext.ts';
import type { StandaloneAggregateNode } from './StandaloneAggregateNode.ts';

/** Drain retained accepted commands through the real Node transaction and authored executor. */
export const drainStandaloneCommands = makeFn(
  'StandaloneNode.drainStandaloneCommands',
)(function* (props: {
  node: StandaloneAggregateNode;
  manual?: boolean;
  expectedNodeId?: string;
}) {
  const { node, manual, expectedNodeId } = props;
  let executed = false;
  for (;;) {
    const appended = yield* executeStandaloneNext({
      node,
      ...(manual === undefined ? {} : { manual }),
      ...(expectedNodeId === undefined ? {} : { expectedNodeId }),
      execute: (command, checkpoint) =>
        executeStandaloneCommand({
          ...node.execution,
          command,
          checkpoint,
          ...(manual === undefined ? {} : { manual }),
        }),
    });
    if (!appended) return executed;
    executed = true;
    if (manual) return true;
  }
});
