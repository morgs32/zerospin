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
  cache(
    page?: (saved: unknown) => IHistoryPage<ROW>,
    checked?: number,
  ): Promise<unknown>;
  decode(value: unknown): IHistoryPage<ROW>;
  fetch(request: IHistoryRequest): Promise<IHistoryPage<ROW>>;
}) {
  const { online, check, current, generation, revoke, cache, decode, fetch } =
    props;
  async function retain(row: ROW, limit: number) {
    await check();
    const checked = await generation();
    if (!current()) throw makeZerospinError('node-tab-detached');
    await cache(saved => {
      const page =
        saved === undefined ? { commands: [], hasOlder: false } : decode(saved);
      const head = page.commands[0]?.actorCommandIndex ?? 0;
      if (head >= row.actorCommandIndex) return page;
      const commands =
        head + 1 === row.actorCommandIndex ? [row, ...page.commands] : [row];
      const rows = commands.slice(0, Math.max(limit, page.commands.length));
      return { commands: rows, hasOlder: rows.length < row.actorCommandIndex };
    }, checked);
    await check();
  }
  async function read(request: IHistoryRequest, cached: boolean) {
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
        await cache(saved => {
          if (saved === undefined) return page;
          const prior = decode(saved);
          return (prior.commands[0]?.actorCommandIndex ?? 0) >
            (page.commands[0]?.actorCommandIndex ?? 0)
            ? prior
            : page;
        }, checked);
      }
      return page;
    } catch (error) {
      if (current() && isSessionDenial(error)) await revoke(checked, current);
      throw error;
    }
  }
  return { read, retain };
}
