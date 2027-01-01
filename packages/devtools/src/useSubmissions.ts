import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import type {
  ISubmission,
  ISubmissionRequest,
} from '@zerospin/core/submission/types';

interface ISubmissionAttachment {
  readonly db: {
    readonly $client: Pick<ISqliteClient, 'subscribeToTableChanges'>;
  };
}

export function useSubmissions(props: {
  readSubmissions: (
    request: ISubmissionRequest,
  ) => Promise<readonly ISubmission[]>;
  subscribe: (listener: () => void) => () => void;
  getAttachment: () => ISubmissionAttachment | null;
  limit?: number;
}) {
  const { readSubmissions, subscribe, getAttachment, limit = 50 } = props;
  const attachment = useSyncExternalStore(subscribe, getAttachment, () => null);
  const currentAttachment = useRef(getAttachment);
  useLayoutEffect(() => {
    currentAttachment.current = getAttachment;
  }, [getAttachment]);
  const [position, setPosition] = useState<{
    attachment: ISubmissionAttachment | null;
    cursors: readonly number[];
  } | null>(null);
  const cursors = position?.attachment === attachment ? position.cursors : [];
  const beforePushIndex = cursors.at(-1);
  const [page, setPage] = useState<{
    attachment: ISubmissionAttachment;
    beforePushIndex: number | undefined;
    data: readonly ISubmission[];
    error: string | null;
  } | null>(null);

  useEffect(() => {
    if (!attachment) return;
    const activeAttachment = attachment;
    let currentRead = 0;
    let active = true;
    function read() {
      const request = ++currentRead;
      void (async () => {
        const result = await Promise.resolve()
          .then(() =>
            readSubmissions({
              limit,
              ...(beforePushIndex === undefined ? {} : { beforePushIndex }),
            }),
          )
          .then(
            data => ({ data, error: null }),
            (error: unknown) => ({
              data: [],
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        if (
          active &&
          request === currentRead &&
          currentAttachment.current() === activeAttachment
        ) {
          setPage({ attachment: activeAttachment, beforePushIndex, ...result });
        }
      })();
    }
    const stop = attachment.db.$client.subscribeToTableChanges(tables => {
      if (tables.has('commands')) read();
    });
    read();
    return () => {
      active = false;
      stop();
    };
  }, [attachment, beforePushIndex, limit, readSubmissions]);

  const current =
    page?.attachment === attachment && page.beforePushIndex === beforePushIndex
      ? page
      : null;
  const last = current?.data.at(-1);
  return {
    data: current?.data ?? [],
    error: current?.error ?? null,
    loading: attachment !== null && current === null,
    hasOlder: current?.data.length === limit,
    hasNewer: cursors.length > 0,
    loadOlder: () => {
      if (last !== undefined) {
        setPosition({ attachment, cursors: [...cursors, last.pushIndex] });
      }
    },
    loadNewer: () => setPosition({ attachment, cursors: cursors.slice(0, -1) }),
  };
}
