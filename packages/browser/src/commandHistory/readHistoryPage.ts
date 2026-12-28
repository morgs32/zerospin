import type { IHistoryRequest } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeZerospinError } from '@zerospin/error';

import { isSessionDenial } from '../Node/nodeRetirement.ts';

import type { IHistoryPage } from './types.ts';

/**
 * History reads use the same attachment, fresh credentials and access retirement
 * as synchronization. An offline reader can only use an already verified page.
 */
export function makeHistoryPageReader<
  ROW extends IHistoryPage['commands'][number],
>(props: {
  online: boolean;
  check(): Promise<void>;
  current(): boolean;
  generation(): Promise<number>;
  revoke(generation: number, active: () => boolean): Promise<void>;
  cache(page?: IHistoryPage<ROW>, checked?: number): Promise<unknown>;
  decode(value: unknown): IHistoryPage<ROW>;
  fetch(request: IHistoryRequest): Promise<IHistoryPage<ROW>>;
}) {
  const { online, check, current, generation, revoke, cache, decode, fetch } =
    props;
  return async (request: IHistoryRequest, cached: boolean) => {
    await check();
    if (cached || !online || !navigator.onLine) {
      const saved = await cache();
      if (saved === undefined) return null;
      const page = decode(saved);
      const before = request.beforeActorCommandIndex ?? Infinity;
      const matches = page.commands.filter(
        row => row.actorCommandIndex < before,
      );
      return {
        commands: matches.slice(0, request.limit),
        hasOlder:
          matches.length > request.limit ||
          (page.hasOlder && online && navigator.onLine),
      };
    }

    const checked = await generation();
    try {
      const page = decode(await fetch(request));
      await check();
      if (!current()) throw makeZerospinError('node-tab-detached');
      if (request.beforeActorCommandIndex === undefined) {
        await cache(page, checked);
      }
      return page;
    } catch (error) {
      if (current() && isSessionDenial(error)) await revoke(checked, current);
      throw error;
    }
  };
}
