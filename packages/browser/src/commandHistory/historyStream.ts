import type { IHistorySubscription } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { mapParseError } from '@zerospin/error';
import type { RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { makeHistoryPageReader } from './readHistoryPage.ts';
import type { IHistoryPage } from './types.ts';

type IRow = IHistoryPage['commands'][number];
export type IHistorySink = { command(row: IRow): Promise<void> };

// All tabs on this Node share one socket. A second tab can finish an older
// initial read after delivery, so replay from the least advanced reader.
type IHistorySocket = Pick<WebSocket, 'readyState' | 'send'>;
export function historyStream<ROW extends { actorCommandIndex: number }>() {
  let socket: IHistorySocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const readers = new Set<{
    through: number;
    deliver(row: ROW): Promise<void>;
  }>();
  function resume() {
    clearTimeout(retry);
    retry = undefined;
    if (socket?.readyState !== 1) return;
    const request: IHistorySubscription = readers.size
      ? {
          type: 'subscribeHistory',
          afterActorCommandIndex: Math.min(
            ...Array.from(readers, r => r.through),
          ),
        }
      : { type: 'unsubscribeHistory' };
    socket.send(JSON.stringify(request));
  }
  return {
    connect(live: IHistorySocket) {
      socket = live;
      if (readers.size) resume();
      return () => {
        if (socket === live) {
          socket = undefined;
          clearTimeout(retry);
          retry = undefined;
        }
      };
    },
    subscribe(through: number, deliver: (row: ROW) => Promise<void>) {
      const earlier = Array.from(readers).every(
        reader => reader.through > through,
      );
      const reader = { through, deliver };
      readers.add(reader);
      if (earlier) resume();
      return () => {
        if (readers.delete(reader) && !readers.size) resume();
      };
    },
    async receive(row: ROW) {
      let gap = false;
      // Iterate the live Set. While A awaits delivery of 6, its cursor is still
      // 5, so B joining at 5 requests no replay. The Set visits B for 6 too.
      // Array.from(readers) would freeze the list before B joined and skip B.
      for (const reader of readers) {
        if (row.actorCommandIndex <= reader.through) continue;
        if (row.actorCommandIndex !== reader.through + 1) {
          gap = true;
          continue;
        }
        try {
          await reader.deliver(row);
          reader.through = row.actorCommandIndex;
        } catch {
          // Cache failures must not block ordinary socket pushes. Retry only
          // interrupted work, from the last successfully applied position.
          if (readers.has(reader) && retry === undefined) {
            retry = setTimeout(resume, 1000);
          }
        }
      }
      if (gap && retry === undefined) resume();
    },
  };
}

const HistoryReaderIdSchema = Schema.NonEmptyString;
const HistorySubscriptionRequestSchema = Schema.Struct({
  id: HistoryReaderIdSchema,
  through: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});
export function historyReaders<ROW extends IRow>() {
  const releases = new Map<string, () => void>();
  return {
    async subscribe(
      input: unknown,
      sink: RpcStub<IHistorySink>,
      page: ReturnType<typeof makeHistoryPageReader<ROW>>,
      stream: ReturnType<typeof historyStream<ROW>>,
    ) {
      const decoded = Schema.decodeUnknownEffect(
        HistorySubscriptionRequestSchema,
      )(input, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'actor-command-page-invalid',
          prefix: 'Invalid command history subscription',
        }),
      );
      const { id, through, limit } = Effect.runSync(decoded);
      releases.get(id)?.();
      const retained = sink.dup();
      const stop = stream.subscribe(through, async row => {
        await page.retain(row, limit);
        if (releases.get(id) !== release) return;
        // IndexedDB is committed. Keep ordinary socket delivery independent
        // of the tab's event loop, which can be suspended in the background.
        void retained.command(row).catch(release);
      });
      const release = () => {
        if (releases.get(id) !== release) return;
        releases.delete(id);
        stop();
        retained[Symbol.dispose]();
      };
      releases.set(id, release);
    },
    unsubscribe(input: unknown) {
      const id = Effect.runSync(
        Schema.decodeUnknownEffect(HistoryReaderIdSchema)(input).pipe(
          mapParseError({
            code: 'actor-command-page-invalid',
            prefix: 'Invalid command history reader ID',
          }),
        ),
      );
      releases.get(id)?.();
    },
    dispose() {
      for (const stop of releases.values()) stop();
    },
  };
}
