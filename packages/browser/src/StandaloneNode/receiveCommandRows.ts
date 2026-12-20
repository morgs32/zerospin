import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';

import type { makeNodeCommandInterests } from '../Node/makeNodeCommandInterests.ts';

import type { IStandaloneSessionAttachment } from './StandaloneBrowserSessionApi.ts';

/** Retain original commands under the bound Node incarnation before scheduling execution. */
export async function receiveCommandRows(props: {
  rows: readonly IAggregateNodeCommand[];
  interests: ReturnType<typeof makeNodeCommandInterests<IAggregateNodeCommand>>;
  attachment: IStandaloneSessionAttachment;
  check(): void;
  drain(): Promise<void>;
}) {
  const { rows, interests, attachment, check, drain } = props;
  let retained = false;
  try {
    for (const command of rows) {
      check();
      // Delivery can precede the transport return, including on an exact retry.
      interests.add([command]);
      try {
        await attachment.node.accept(command, attachment.boundNodeId, check);
        retained = true;
      } catch (error) {
        interests.rejected(command);
        throw error;
      }
    }
  } finally {
    if (retained) void drain().catch(() => undefined);
  }
}
